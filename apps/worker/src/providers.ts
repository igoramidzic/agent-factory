/**
 * The only place that knows which adapter implements which port. Adding a
 * provider means adding a case to one of these functions; nothing else changes.
 * Model providers, for the in-process agent loop, live in ./models.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLI_AGENT_PRESETS,
  parseEnvList,
  parseFileList,
  projectRoot,
  resolveDataDir,
  type CliAgentConfig,
  type Env,
  type PipelineConfig,
  type SandboxProvider,
  type ScmProvider,
  type ScmRegistry,
} from "@af/core";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createFlySandboxProvider, parseMemoryMb } from "@af/sandbox-fly";
import { createProcessSandboxProvider } from "@af/sandbox-process";
import { createGitScm } from "@af/scm-git";
import { createGitHubScm } from "@af/scm-github";
import { createGitLabScm } from "@af/scm-gitlab";

function createGitHub(env: Env): ScmProvider {
  if (env.AF_SCM_GITHUB_AUTH === "app") {
    const privateKey =
      env.GITHUB_APP_PRIVATE_KEY ??
      (env.GITHUB_APP_PRIVATE_KEY_PATH
        ? readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH, "utf8")
        : undefined);
    if (!env.GITHUB_APP_ID || !privateKey) {
      throw new Error(
        "AF_SCM_GITHUB_AUTH=app needs GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY (or GITHUB_APP_PRIVATE_KEY_PATH).",
      );
    }
    return createGitHubScm({
      auth: { kind: "app", appId: env.GITHUB_APP_ID, privateKey },
      mode: env.AF_SCM_GITHUB_MODE,
      apiUrl: env.GITHUB_API_URL,
    });
  }
  if (!env.GITHUB_TOKEN) throw new Error("AF_SCM_GITHUB_AUTH=token needs GITHUB_TOKEN.");
  return createGitHubScm({
    auth: { kind: "token", token: env.GITHUB_TOKEN },
    mode: env.AF_SCM_GITHUB_MODE,
    apiUrl: env.GITHUB_API_URL,
  });
}

/**
 * SCM providers are created on first use, so a TLA on plain git does not need
 * GitHub credentials, and one catalog can have TLAs on both.
 *
 *   github  the GitHub API: opens pull requests, requests reviewers
 *   gitlab  git for the code and the GitLab API for merge requests, one token
 *   git     plain git with this machine's own credentials: pushes a branch
 */
export interface ScmOverrides {
  /** Used instead of GITLAB_TOKEN: the token of the person a task is for. */
  gitlabToken?: string;
  /** Said instead of "needs GITLAB_TOKEN" when there is neither. */
  gitlabMissing?: string;
}

export function createScmRegistry(env: Env, overrides: ScmOverrides = {}): ScmRegistry {
  const gitlabToken = overrides.gitlabToken ?? env.GITLAB_TOKEN;
  const factories: Record<string, () => ScmProvider> = {
    github: () => createGitHub(env),
    git: () =>
      createGitScm({
        dataDir: resolveDataDir(env),
        urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
        mode: env.AF_SCM_GIT_MODE,
        author: { name: env.AF_SCM_GIT_AUTHOR_NAME, email: env.AF_SCM_GIT_AUTHOR_EMAIL },
        baseDir: projectRoot(),
        pushOptions: env.AF_SCM_GIT_PUSH_OPTIONS.split(",")
          .map((option) => option.trim())
          .filter(Boolean),
      }),
    gitlab: () => {
      if (!gitlabToken) {
        throw new Error(
          overrides.gitlabMissing ??
            "scmProvider gitlab needs GITLAB_TOKEN: an access token with the api scope. Without one, use scmProvider git, which pushes branches with this machine's own git credentials.",
        );
      }
      return createGitLabScm({
        url: env.AF_SCM_GITLAB_URL,
        token: gitlabToken,
        mode: env.AF_SCM_GITLAB_MODE,
        dataDir: resolveDataDir(env),
        gitUrlTemplate: env.AF_SCM_GITLAB_GIT_URL_TEMPLATE,
        author: { name: env.AF_SCM_GIT_AUTHOR_NAME, email: env.AF_SCM_GIT_AUTHOR_EMAIL },
      });
    },
  };
  const created = new Map<string, ScmProvider>();
  return {
    get(providerId) {
      let provider = created.get(providerId);
      if (!provider) {
        const factory = factories[providerId];
        if (!factory) {
          throw new Error(
            `Unknown SCM provider "${providerId}". Known: ${Object.keys(factories).join(", ")}.`,
          );
        }
        provider = factory();
        created.set(providerId, provider);
      }
      return provider;
    },
  };
}

export function createSandboxProvider(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): SandboxProvider {
  switch (env.AF_SANDBOX_PROVIDER) {
    case "docker":
      return createDockerSandboxProvider({
        runtime: env.AF_SANDBOX_RUNTIME,
        image: env.AF_SANDBOX_IMAGE,
        network: env.AF_SANDBOX_NETWORK,
        memory: env.AF_SANDBOX_MEMORY,
        cpus: env.AF_SANDBOX_CPUS,
        env: parseEnvList(env.AF_SANDBOX_ENV, source),
        files: parseFileList(env.AF_SANDBOX_FILES, projectRoot()),
        volumes: env.AF_SANDBOX_VOLUMES.split(",")
          .map((volume) => volume.trim())
          .filter(Boolean),
      });
    case "fly": {
      if (!env.FLY_API_TOKEN || !env.AF_SANDBOX_FLY_APP) {
        throw new Error("AF_SANDBOX_PROVIDER=fly needs FLY_API_TOKEN and AF_SANDBOX_FLY_APP.");
      }
      if (env.AF_SANDBOX_ENV || env.AF_SANDBOX_FILES || env.AF_SANDBOX_VOLUMES) {
        throw new Error(
          "AF_SANDBOX_ENV, AF_SANDBOX_FILES and AF_SANDBOX_VOLUMES are for the container provider; Fly sandboxes take none of them.",
        );
      }
      const cpus = Number(env.AF_SANDBOX_CPUS);
      if (!Number.isInteger(cpus) || cpus < 1) {
        throw new Error(
          `AF_SANDBOX_CPUS must be a whole number for Fly, got "${env.AF_SANDBOX_CPUS}".`,
        );
      }
      return createFlySandboxProvider({
        token: env.FLY_API_TOKEN,
        app: env.AF_SANDBOX_FLY_APP,
        image: env.AF_SANDBOX_IMAGE,
        region: env.AF_SANDBOX_FLY_REGION || undefined,
        cpuKind: env.AF_SANDBOX_FLY_CPU_KIND,
        cpus,
        memoryMb: parseMemoryMb(env.AF_SANDBOX_MEMORY),
        apiUrl: env.AF_SANDBOX_FLY_API_URL,
        standby: env.AF_SANDBOX_STANDBY,
      });
    }
    case "process": {
      if (env.AF_SANDBOX_VOLUMES) {
        throw new Error(
          "AF_SANDBOX_VOLUMES is for the container provider; with AF_SANDBOX_PROVIDER=process every sandbox already shares this machine's files.",
        );
      }
      return createProcessSandboxProvider({
        root: join(resolveDataDir(env), "sandboxes"),
        env: parseEnvList(env.AF_SANDBOX_ENV, source),
        files: parseFileList(env.AF_SANDBOX_FILES, projectRoot()),
      });
    }
    default:
      throw new Error(
        `Unknown sandbox provider "${env.AF_SANDBOX_PROVIDER}". Known: docker, fly, process.`,
      );
  }
}

/**
 * The agent CLI the pipeline runs inside the sandbox, or undefined when the
 * agent is the in-process model loop (AF_AGENT_ENGINE=api).
 */
export function cliAgentConfig(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): CliAgentConfig | undefined {
  if (env.AF_AGENT_ENGINE !== "cli") return undefined;
  const preset = env.AF_AGENT_CLI === "custom" ? undefined : CLI_AGENT_PRESETS[env.AF_AGENT_CLI];
  const command = env.AF_AGENT_COMMAND ?? preset?.command;
  if (!command) throw new Error("AF_AGENT_CLI=custom needs AF_AGENT_COMMAND.");
  return {
    name: preset?.name ?? "the agent CLI",
    command,
    // A command of one's own says nothing about how to resume: only its own resume command does.
    resumeCommand:
      env.AF_AGENT_RESUME_COMMAND ?? (env.AF_AGENT_COMMAND ? undefined : preset?.resumeCommand),
    format: env.AF_AGENT_OUTPUT ?? preset?.format ?? "text",
    check: env.AF_AGENT_COMMAND ? undefined : preset?.check,
    model: env.AF_AGENT_MODEL,
    reviewerModel: env.AF_AGENT_REVIEWER_MODEL,
    env: parseEnvList(env.AF_AGENT_ENV, source),
    timeoutMs: env.AF_AGENT_TIMEOUT_MINUTES * 60_000,
    pty: env.AF_AGENT_PTY,
  };
}

export function pipelineConfig(env: Env): PipelineConfig {
  return {
    authorModel: env.AF_AUTHOR_MODEL,
    reviewerModel: env.AF_REVIEWER_MODEL,
    resolverModel: env.AF_RESOLVER_MODEL,
    effort: env.AF_MODEL_EFFORT,
    maxReviewRounds: env.AF_MAX_REVIEW_ROUNDS,
    maxCheckFixAttempts: env.AF_MAX_CHECK_FIX_ATTEMPTS,
    authorMaxTurns: env.AF_AUTHOR_MAX_TURNS,
    reviewerMaxTurns: env.AF_REVIEWER_MAX_TURNS,
    verifyTimeoutMs: env.AF_VERIFY_TIMEOUT_SECONDS * 1000,
    baseline: env.AF_VERIFY_BASELINE,
    parallelChecks: env.AF_VERIFY_PARALLEL,
    branchPrefix: env.AF_BRANCH_PREFIX,
    sandboxImage: env.AF_SANDBOX_IMAGE,
  };
}

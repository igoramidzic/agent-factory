/**
 * The only place that knows which adapter implements which port. Adding a
 * provider means adding a case to one of these functions; nothing else changes.
 * Model providers, for the in-process agent loop, live in ./models.
 */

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
import { createGitScm } from "@af/scm-git";

/** SCM providers are created on first use. */
export function createScmRegistry(env: Env): ScmRegistry {
  const factories: Record<string, () => ScmProvider> = {
    git: () =>
      createGitScm({
        dataDir: resolveDataDir(env),
        urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
        mode: env.AF_SCM_GIT_MODE,
        author: { name: env.AF_SCM_GIT_AUTHOR_NAME, email: env.AF_SCM_GIT_AUTHOR_EMAIL },
        baseDir: projectRoot(),
      }),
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
  return createDockerSandboxProvider({
    runtime: env.AF_SANDBOX_RUNTIME,
    image: env.AF_SANDBOX_IMAGE,
    network: env.AF_SANDBOX_NETWORK,
    memory: env.AF_SANDBOX_MEMORY,
    cpus: env.AF_SANDBOX_CPUS,
    env: parseEnvList(env.AF_SANDBOX_ENV, source),
    files: parseFileList(env.AF_SANDBOX_FILES, projectRoot()),
  });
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

/**
 * The only place that knows which adapter implements which port. Adding a
 * provider means adding a case to one of these functions; nothing else changes.
 * Model providers live in @af/models.
 */

import { join } from "node:path";
import {
  OFFLINE_ENV,
  parseEnvList,
  parseFileList,
  projectRoot,
  resolveDataDir,
  type NetworkTargets,
  type Env,
  type SandboxProvider,
  type ScmProvider,
  type ScmRegistry,
} from "@af/core";
import { createCloudRunSandboxProvider } from "@af/sandbox-cloud-run";
import { CLOUD_RUN_TEMPLATES } from "./environment-image";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createProcessSandboxProvider } from "@af/sandbox-process";
import { createGitScm, createGitHubScm } from "@af/scm-git";
import { createGitLabScm } from "@af/scm-gitlab";

/**
 * SCM providers are created on first use, so a TLA on plain git does not need
 * GitLab credentials, and one catalog can have TLAs on both.
 *
 *   github  local GitHub CLI account for git and pull requests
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
    github: () => {
      if (env.AF_PROFILE !== "local" || env.AF_AUTH_PROVIDER !== "local") {
        throw new Error("GitHub CLI access requires the local profile and local authentication.");
      }
      if (!env.AF_GITHUB_ENABLED) throw new Error("GitHub is disabled.");
      return createGitHubScm({
        dataDir: resolveDataDir(env),
        mode: env.AF_SCM_GIT_MODE,
        author: { name: env.AF_SCM_GIT_AUTHOR_NAME, email: env.AF_SCM_GIT_AUTHOR_EMAIL },
      });
    },
    gitlab: () => {
      if (!env.AF_GITLAB_ENABLED) throw new Error("GitLab is disabled.");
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

/** What every command in a sandbox gets. A setting the operator names wins over ours. */
export function sandboxCommandEnv(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const offline =
    (env.AF_SANDBOX_PROVIDER === "cloud-run" && !env.AF_SANDBOX_CLOUD_RUN_EGRESS) ||
    (env.AF_SANDBOX_PROVIDER === "docker" && env.AF_SANDBOX_NETWORK === "none");
  return { ...(offline && OFFLINE_ENV), ...parseEnvList(env.AF_SANDBOX_ENV, source) };
}

/** For the operator at startup: what commands will miss that this service has. No values. */
export function sandboxNetworkNotice(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): string | undefined {
  if (env.AF_SANDBOX_PROVIDER === "cloud-run" && !env.AF_SANDBOX_CLOUD_RUN_EGRESS)
    return "Chat boxes start without network, so dependency installs fail. AF_SANDBOX_CLOUD_RUN_EGRESS=true turns it on. See docs/cloud-run.md.";
  const proxied = (values: Record<string, string | undefined>) =>
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((name) => values[name]);
  if (proxied(source) && !proxied(sandboxCommandEnv(env, source)))
    return "This service uses a proxy that chat boxes do not get, so their downloads can fail. Name its variables in AF_SANDBOX_ENV: HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy.";
  return undefined;
}

/** The registries and proxy that boxes are told to use, for comparing networks. */
export function boxNetworkTargets(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): NetworkTargets {
  const values = sandboxCommandEnv(env, source);
  const usable = (value: string | undefined): value is string =>
    value !== undefined && /^https?:\/\//i.test(value) && URL.canParse(value);
  const seen = new Set<string>();
  const registries = Object.entries(values)
    .filter(([name]) => /registry|index_url/i.test(name))
    .map(([, value]) => value)
    .filter((value) => {
      if (!usable(value) || seen.has(new URL(value).host)) return false;
      return Boolean(seen.add(new URL(value).host));
    });
  return {
    proxy: [values.https_proxy, values.HTTPS_PROXY, values.http_proxy, values.HTTP_PROXY].find(
      usable,
    ),
    registries: registries.length ? registries : ["https://registry.npmjs.org"],
  };
}

export function createSandboxProvider(
  env: Env,
  source: Record<string, string | undefined> = process.env,
): SandboxProvider {
  const sandboxEnv = sandboxCommandEnv(env, source);
  const files = parseFileList(env.AF_SANDBOX_FILES, projectRoot());
  // Reject common credential mounts. Trusted operators still control file contents.
  const credentials =
    /(?:^|[/\\])(?:\.config[/\\]gh|application_default_credentials\.json|\.gcloud|\.config[/\\]gcloud|\.gemini|\.pi|\.aws|\.ssh|\.netrc)(?:[/\\]|$)/i;
  if (
    files.some(
      (f) =>
        credentials.test(f.source) ||
        credentials.test(f.target) ||
        f.source === source.GOOGLE_APPLICATION_CREDENTIALS,
    ) ||
    env.AF_SANDBOX_VOLUMES.split(",").some((v) => credentials.test(v.split(":")[1] ?? ""))
  ) {
    throw new Error(
      "Remove credential mounts from AF_SANDBOX_FILES and AF_SANDBOX_VOLUMES. Commands a model runs can read them.",
    );
  }
  for (const key of [
    "GOOGLE_OAUTH_ACCESS_TOKEN",
    "CLOUDSDK_AUTH_ACCESS_TOKEN",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_API_KEY",
    "GOOGLE_CLOUD_API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "GEMINI_API_KEY",
    "ANTHROPIC_API_KEY",
    "AF_RUNNER_TOKEN",
    "GITLAB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "AF_SECRET_KEY",
    "AF_JIRA_CLIENT_SECRET",
    "DATABASE_URL",
    "AF_BOOTSTRAP_TOKEN",
  ]) {
    if (Object.hasOwn(sandboxEnv, key))
      throw new Error(
        `Remove ${key} from AF_SANDBOX_ENV. Credentials must stay out of commands a model runs.`,
      );
  }
  switch (env.AF_SANDBOX_PROVIDER) {
    case "docker":
      return createDockerSandboxProvider({
        runtime: env.AF_SANDBOX_RUNTIME,
        // Factories sharing a container runtime but not a database each sweep only
        // their own sandboxes: another factory's tasks have no lease here.
        ...(env.AF_DB_SCHEMA && { factoryId: env.AF_DB_SCHEMA }),
        image: env.AF_SANDBOX_IMAGE,
        network: env.AF_SANDBOX_NETWORK,
        memory: env.AF_SANDBOX_MEMORY,
        cpus: env.AF_SANDBOX_CPUS,
        env: sandboxEnv,
        files,
        volumes: env.AF_SANDBOX_VOLUMES.split(",")
          .map((volume) => volume.trim())
          .filter(Boolean),
      });
    case "process": {
      if (env.AF_SANDBOX_VOLUMES) {
        throw new Error(
          "AF_SANDBOX_VOLUMES is for the container provider; with AF_SANDBOX_PROVIDER=process every sandbox already shares this machine's files.",
        );
      }
      return createProcessSandboxProvider({
        root: join(resolveDataDir(env), "sandboxes"),
        env: sandboxEnv,
        files,
      });
    }
    case "cloud-run": {
      if (env.AF_SANDBOX_VOLUMES || files.length) {
        throw new Error(
          "AF_SANDBOX_FILES and AF_SANDBOX_VOLUMES are not used with AF_SANDBOX_PROVIDER=cloud-run. Put what a sandbox needs in the sandbox template's image.",
        );
      }
      // One template for everything when the operator names it. Otherwise the
      // toolchain chosen for a chat names its template, and any other image
      // (a repository's own, say) gets the universal one.
      const single = env.AF_SANDBOX_CLOUD_RUN_TEMPLATE;
      return createCloudRunSandboxProvider({
        template: single ?? CLOUD_RUN_TEMPLATES.universal,
        templates: single ? {} : CLOUD_RUN_TEMPLATES,
        egress: env.AF_SANDBOX_CLOUD_RUN_EGRESS,
        root: join(resolveDataDir(env), "cloud-run-sandboxes"),
        env: sandboxEnv,
      });
    }
    default:
      throw new Error(`Unknown sandbox provider. Known: docker, process, cloud-run.`);
  }
}

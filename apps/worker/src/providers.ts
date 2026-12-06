/**
 * The only place that knows which adapter implements which port. Adding a
 * provider means adding a case to one of these functions; nothing else changes.
 * Model providers live in ./models.
 */

import { readFileSync } from "node:fs";
import type { Env, PipelineConfig, SandboxProvider, ScmProvider, ScmRegistry } from "@af/core";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createFlySandboxProvider, parseMemoryMb } from "@af/sandbox-fly";
import { createGitHubScm } from "@af/scm-github";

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

/** SCM providers are created on first use, so a TLA on GitLab does not need GitHub credentials. */
export function createScmRegistry(env: Env): ScmRegistry {
  const factories: Record<string, () => ScmProvider> = {
    github: () => createGitHub(env),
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

export function createSandboxProvider(env: Env): SandboxProvider {
  switch (env.AF_SANDBOX_PROVIDER) {
    case "docker":
      return createDockerSandboxProvider({
        runtime: env.AF_SANDBOX_RUNTIME,
        image: env.AF_SANDBOX_IMAGE,
        network: env.AF_SANDBOX_NETWORK,
        memory: env.AF_SANDBOX_MEMORY,
        cpus: env.AF_SANDBOX_CPUS,
      });
    case "fly": {
      if (!env.FLY_API_TOKEN || !env.AF_SANDBOX_FLY_APP) {
        throw new Error("AF_SANDBOX_PROVIDER=fly needs FLY_API_TOKEN and AF_SANDBOX_FLY_APP.");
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
    default:
      throw new Error(`Unknown sandbox provider "${env.AF_SANDBOX_PROVIDER}". Known: docker, fly.`);
  }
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

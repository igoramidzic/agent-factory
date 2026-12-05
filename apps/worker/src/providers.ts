/**
 * The only place that knows which adapter implements which port. Adding a
 * provider means adding a case to one of these functions; nothing else changes.
 */

import { readFileSync } from "node:fs";
import type {
  Env,
  ModelProvider,
  PipelineConfig,
  SandboxProvider,
  ScmProvider,
  ScmRegistry,
} from "@af/core";
import { createAnthropicModel } from "@af/model-anthropic";
import { cleanupOrphans, createDockerSandboxProvider } from "@af/sandbox-docker";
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

export function createModelProvider(env: Env): ModelProvider {
  switch (env.AF_MODEL_PROVIDER) {
    case "anthropic":
      if (!env.ANTHROPIC_API_KEY)
        throw new Error("AF_MODEL_PROVIDER=anthropic needs ANTHROPIC_API_KEY.");
      return createAnthropicModel({ apiKey: env.ANTHROPIC_API_KEY });
    default:
      throw new Error(`Unknown model provider "${env.AF_MODEL_PROVIDER}". Known: anthropic.`);
  }
}

export interface SandboxRuntime {
  provider: SandboxProvider;
  /** Removes sandboxes a crashed worker left behind. Returns how many. */
  cleanup(): Promise<number>;
}

export function createSandboxRuntime(env: Env): SandboxRuntime {
  switch (env.AF_SANDBOX_PROVIDER) {
    case "docker":
      return {
        provider: createDockerSandboxProvider({
          runtime: env.AF_SANDBOX_RUNTIME,
          image: env.AF_SANDBOX_IMAGE,
          network: env.AF_SANDBOX_NETWORK,
          memory: env.AF_SANDBOX_MEMORY,
          cpus: env.AF_SANDBOX_CPUS,
        }),
        cleanup: () =>
          cleanupOrphans({
            runtime: env.AF_SANDBOX_RUNTIME,
            olderThanMs: env.AF_SANDBOX_ORPHAN_MINUTES * 60_000,
          }),
      };
    default:
      throw new Error(`Unknown sandbox provider "${env.AF_SANDBOX_PROVIDER}". Known: docker.`);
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
    baselineVerify: env.AF_VERIFY_BASELINE,
    branchPrefix: env.AF_BRANCH_PREFIX,
    sandboxImage: env.AF_SANDBOX_IMAGE,
  };
}

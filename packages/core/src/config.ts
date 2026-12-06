/**
 * The configuration layer. Everything environment-specific comes from here:
 * process environment for infrastructure and secrets, and one YAML file for the
 * organisation (TLAs, repos, members). Nothing else in the codebase reads
 * `process.env`, and no cloud resource name is hardcoded anywhere.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

// ---------------------------------------------------------------------------
// factory.yaml: the organisation
// ---------------------------------------------------------------------------

const repoConfigSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, dot, dash, underscore"),
  /** Provider-side identifier, e.g. `owner/name`. */
  slug: z.string().min(1),
  description: z.string().default(""),
  aliases: z.array(z.string()).default([]),
  defaultBranch: z.string().optional(),
  setup: z.array(z.string()).optional(),
  verify: z.array(z.string()).optional(),
  sandboxImage: z.string().optional(),
  readOnly: z.boolean().default(false),
});

const tlaConfigSchema = z.object({
  key: z.string().regex(/^[A-Z]{3}$/, "a TLA key is exactly three upper-case letters"),
  name: z.string().min(1),
  description: z.string().default(""),
  scmProvider: z.string().optional(),
  maxReviewRounds: z.number().int().min(1).max(10).optional(),
  authorModel: z.string().optional(),
  reviewerModel: z.string().optional(),
  sandboxImage: z.string().optional(),
  /** `members`: only listed members may submit. `any-user`: any authenticated user. */
  submission: z.enum(["members", "any-user"]).default("members"),
  /** Emails of users who belong to this TLA. */
  members: z.array(z.string()).default([]),
  repos: z.array(repoConfigSchema).default([]),
});

const userConfigSchema = z.object({
  email: z.string().min(3),
  name: z.string().min(1),
  admin: z.boolean().default(false),
  /** Login per SCM provider, e.g. `{ github: "octocat" }`. */
  scm: z.record(z.string(), z.string()).default({}),
});

export const factoryConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    defaults: z
      .object({
        scmProvider: z.string().default("github"),
      })
      .prefault({}),
    tlas: z.array(tlaConfigSchema).default([]),
    users: z.array(userConfigSchema).default([]),
  })
  .superRefine((config, ctx) => {
    const keys = new Set<string>();
    config.tlas.forEach((tla, tlaIndex) => {
      if (keys.has(tla.key)) {
        ctx.addIssue({
          code: "custom",
          message: `duplicate TLA key ${tla.key}`,
          path: ["tlas", tlaIndex, "key"],
        });
      }
      keys.add(tla.key);
      const names = new Set<string>();
      tla.repos.forEach((repo, repoIndex) => {
        const name = repo.name.toLowerCase();
        if (names.has(name)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicate repo ${repo.name} in ${tla.key}`,
            path: ["tlas", tlaIndex, "repos", repoIndex, "name"],
          });
        }
        names.add(name);
      });
    });
  });

export type FactoryConfig = z.infer<typeof factoryConfigSchema>;
export type TlaConfig = z.infer<typeof tlaConfigSchema>;
export type RepoConfig = z.infer<typeof repoConfigSchema>;

export function parseFactoryConfig(yamlText: string): FactoryConfig {
  return factoryConfigSchema.parse(parseYaml(yamlText) ?? {});
}

export function loadFactoryConfig(path: string): FactoryConfig {
  return parseFactoryConfig(readFileSync(path, "utf8"));
}

// ---------------------------------------------------------------------------
// Environment: infrastructure, adapters, secrets, limits
// ---------------------------------------------------------------------------

const int = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const flag = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback ? "true" : "false")
    .transform((value) => value === "true" || value === "1");

export const envSchema = z.object({
  DATABASE_URL: z.string().default("postgres://af:af@localhost:5432/agent_factory"),
  AF_CONFIG_PATH: z.string().default("config/factory.yaml"),

  AF_API_HOST: z.string().default("127.0.0.1"),
  AF_API_PORT: int(8080),

  /** Which adapter implements each port. */
  AF_AUTH_PROVIDER: z.string().default("token"),
  /** The model provider for model names without a `provider:` prefix. */
  AF_MODEL_PROVIDER: z.string().default("anthropic"),
  AF_SANDBOX_PROVIDER: z.string().default("docker"),

  // SCM: GitHub
  AF_SCM_GITHUB_AUTH: z.enum(["token", "app"]).default("token"),
  AF_SCM_GITHUB_MODE: z.enum(["read-write", "read-only"]).default("read-write"),
  GITHUB_API_URL: z.string().default("https://api.github.com"),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY_PATH: z.string().optional(),

  // Self-service: people sign in with GitHub from the CLI and connect their own
  // repositories by installing the GitHub App. On when GITHUB_APP_CLIENT_ID is set.
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  /** Needed to refresh expiring user tokens; not needed when the App's tokens do not expire. */
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),
  /** The App's URL name: github.com/apps/<slug>. */
  GITHUB_APP_SLUG: z.string().optional(),
  /** Encrypts people's provider tokens at rest. Any long random string. */
  AF_SECRET_KEY: z.string().min(16).optional(),
  /** `allowlist`: only AF_SIGNUP_ALLOW and people already in the catalog. `open`: anyone. */
  AF_SIGNUP: z.enum(["allowlist", "open"]).default("allowlist"),
  /** Comma-separated provider logins that may sign up, e.g. `octocat,hubot`. */
  AF_SIGNUP_ALLOW: z.string().default(""),
  /** Tasks one person may have queued, running or waiting at once. Admins are exempt. */
  AF_USER_MAX_ACTIVE_TASKS: int(5),

  // Models. A model name is `provider:model`; a bare name belongs to
  // AF_MODEL_PROVIDER. Each provider needs its key only when a name points at it.
  ANTHROPIC_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  AF_AUTHOR_MODEL: z.string().default("claude-opus-5-5"),
  AF_REVIEWER_MODEL: z.string().default("claude-opus-5-5"),
  AF_RESOLVER_MODEL: z.string().default("claude-opus-5-5"),
  AF_MODEL_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),

  // Sandbox: OCI containers
  /** The container CLI: `docker` or `podman`. */
  AF_SANDBOX_RUNTIME: z.string().default("docker"),
  AF_SANDBOX_IMAGE: z.string().default("node:24-bookworm"),
  AF_SANDBOX_NETWORK: z.string().default("bridge"),
  AF_SANDBOX_MEMORY: z.string().default("3g"),
  AF_SANDBOX_CPUS: z.string().default("2"),
  /**
   * Fly only: how many stopped Machines to keep ready with the default image
   * already on their host. A task then starts one in seconds instead of waiting
   * for the image to be pulled. Stopped Machines cost storage only.
   */
  AF_SANDBOX_STANDBY: z.coerce.number().int().min(0).max(10).default(0),

  // Sandbox: Fly Machines (AF_SANDBOX_PROVIDER=fly). Image, memory and CPUs above apply too.
  /** Token that may manage Machines in the sandbox app, and nothing else. */
  FLY_API_TOKEN: z.string().optional(),
  /** The Fly app that holds sandbox Machines, on a private network of its own. */
  AF_SANDBOX_FLY_APP: z.string().optional(),
  /** Fly region code, e.g. `iad`. Empty: the region nearest the worker. */
  AF_SANDBOX_FLY_REGION: z.string().optional(),
  AF_SANDBOX_FLY_CPU_KIND: z.enum(["shared", "performance"]).default("shared"),
  AF_SANDBOX_FLY_API_URL: z.string().default("https://api.machines.dev"),

  // Worker and pipeline limits
  AF_WORKER_CONCURRENCY: int(2),
  AF_WORKER_LEASE_SECONDS: int(120),
  AF_WORKER_MAX_ATTEMPTS: int(3),
  AF_MAX_REVIEW_ROUNDS: int(3),
  AF_MAX_CHECK_FIX_ATTEMPTS: int(2),
  AF_AUTHOR_MAX_TURNS: int(80),
  AF_REVIEWER_MAX_TURNS: int(40),
  AF_VERIFY_TIMEOUT_SECONDS: int(900),
  /**
   * When the checks run on the base commit, to tell failures that were already
   * there from new ones. `lazy`: only a check that fails on the change. `eager`:
   * every check, before the author starts. `off`: never. (`true` and `false` are
   * the old names for `eager` and `off`.)
   */
  AF_VERIFY_BASELINE: z
    .enum(["lazy", "eager", "off", "true", "false", "1", "0"])
    .default("lazy")
    .transform((value) =>
      value === "true" || value === "1"
        ? "eager"
        : value === "false" || value === "0"
          ? "off"
          : value,
    ),
  /**
   * Run a change's checks at the same time instead of one after another. A check
   * that fails this way is run again alone before the failure counts, so this
   * pays off only where checks usually pass and do not slow each other down.
   */
  AF_VERIFY_PARALLEL: flag(false),
  AF_BRANCH_PREFIX: z.string().default("agent-factory/"),

  /** Apply pending migrations and sync the catalog file when the API starts. */
  AF_AUTO_MIGRATE: flag(true),
  /** Remove sandboxes left behind by crashed workers once they are this old. */
  AF_SANDBOX_ORPHAN_MINUTES: int(120),

  LOG_LEVEL: z.string().default("info"),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  return envSchema.parse(cleaned);
}

/** The nearest ancestor of `start` (inclusive) that contains `relativePath`, or null. */
export function findUp(relativePath: string, start: string = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, relativePath);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Local development convenience: load the nearest `.env` above the working
 * directory. Variables already set in the environment win, so in a deployed
 * environment (where the platform injects config) this is a no-op.
 */
export function loadDotEnv(start: string = process.cwd()): string | null {
  const path = findUp(".env", start);
  if (path) process.loadEnvFile(path);
  return path;
}

/** Absolute paths pass through; relative ones are looked up from the working directory upward. */
export function resolveConfigPath(path: string, start: string = process.cwd()): string | null {
  if (isAbsolute(path)) return existsSync(path) ? path : null;
  return findUp(path, start);
}

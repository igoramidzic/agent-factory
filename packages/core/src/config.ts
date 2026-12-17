/**
 * The configuration layer. Everything environment-specific comes from here:
 * process environment for infrastructure and secrets, and one YAML file for the
 * organisation (TLAs, repos, members). Nothing else in the codebase reads
 * `process.env`, and no cloud resource name is hardcoded anywhere.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

// ---------------------------------------------------------------------------
// factory.yaml: the organisation
// ---------------------------------------------------------------------------

const repoConfigSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, dot, dash, underscore"),
  /**
   * What the SCM adapter knows the repository by. For `gitlab`: the project path, `group/subgroup/name`, or its clone URL. For
   * `git`: a clone URL, a path on this machine, or the part that goes into
   * AF_SCM_GIT_URL_TEMPLATE (`group/name`).
   */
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
  /** Login per SCM provider, e.g. `{ gitlab: "jdoe" }`. */
  scm: z.record(z.string(), z.string()).default({}),
});

export const factoryConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    defaults: z
      .object({
        scmProvider: z.string().default("gitlab"),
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

/**
 * A profile is a set of defaults, chosen with AF_PROFILE. It changes nothing that
 * is set explicitly: every variable below still wins over its profile's value.
 *
 *   cloud  The deployed factory, and the default: API tokens and GitLab or OIDC sign-in,
 *          the model loop in the worker, sandboxes from AF_SANDBOX_PROVIDER.
 *   local  One machine: no sign-in, an agent CLI inside each sandbox, sandboxes
 *          in Podman (or Docker) from the image `pnpm sandbox:build` makes.
 *
 * Which SCM a TLA uses (`gitlab` opens merge requests, `git` pushes branches) is the catalog's `scmProvider`, so all can be in use at
 * once under either profile.
 */
export const PROFILES = {
  cloud: {},
  local: {
    AF_AUTH_PROVIDER: "local",
    AF_AGENT_ENGINE: "cli",
    AF_SANDBOX_PROVIDER: "docker",
    AF_SANDBOX_RUNTIME: "podman",
    AF_SANDBOX_IMAGE: "agent-factory-sandbox:latest",
  },
} as const satisfies Record<string, Record<string, string>>;
export type Profile = keyof typeof PROFILES;

export const envSchema = z.object({
  /** The set of defaults to start from: see PROFILES. */
  AF_PROFILE: z.enum(["cloud", "local"]).default("cloud"),

  DATABASE_URL: z.string().default("postgres://af:af@localhost:5432/agent_factory"),
  /**
   * `password`: the password is in DATABASE_URL. `gcp-iam`: none; connections sign
   * in as the Google Cloud service account this runs as (Cloud SQL IAM database
   * authentication), and DATABASE_URL names that IAM user and the socket:
   * `postgres://<user>@localhost/<database>?host=/cloudsql/<connection name>`.
   * Or leave DATABASE_URL alone and give the three parts in AF_DB_HOST (the socket
   * directory), AF_DB_USER and AF_DB_NAME.
   */
  AF_DB_AUTH: z.enum(["password", "gcp-iam"]).default("password"),
  /** Private IP and automatic IAM auth via Google's Cloud SQL connector. */
  AF_CLOUD_SQL_INSTANCE: z
    .string()
    .regex(/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/)
    .optional(),
  AF_DB_POOL_MAX: z.coerce.number().int().min(2).max(50).default(8),
  AF_DB_HOST: z.string().optional(),
  AF_DB_USER: z.string().optional(),
  AF_DB_NAME: z.string().optional(),
  /** A schema to keep the factory's tables in, for a database shared with other applications. */
  AF_DB_SCHEMA: z.string().optional(),
  AF_CONFIG_PATH: z.string().default("config/factory.yaml"),

  AF_API_HOST: z.string().default("127.0.0.1"),
  AF_API_PORT: int(8080),

  // Which adapter implements each port.
  /**
   * `token`: API tokens, and GitLab or OIDC sign-in when configured below. `local`: everyone
   * who can reach the API is the one local user (the API then listens on this
   * machine only).
   */
  AF_AUTH_PROVIDER: z.string().default("token"),
  /**
   * `<email>:<token>`: registers that API token for that person when the API
   * starts, for a deployment where nobody can run `admin token create`. The token
   * is `af_` and at least 21 more characters; keep it in the platform's secrets.
   */
  AF_BOOTSTRAP_TOKEN: z.string().optional(),
  /** Who the local user is. Default: this machine's `git config user.email` / `user.name`. */
  AF_LOCAL_USER_EMAIL: z.string().optional(),
  AF_LOCAL_USER_NAME: z.string().optional(),
  /**
   * `docker`: containers on this machine, through AF_SANDBOX_RUNTIME. `process`:
   * directories and child processes on the worker's own machine, for a worker that
   * is itself in a disposable container and cannot start another
   * (docs/cloud-run.md); that container is then the only boundary.
   */
  AF_SANDBOX_PROVIDER: z.string().default("docker"),

  /**
   * People sign in by giving the API a GitLab access token of their own (api
   * scope): `af login --token <it>`, or the sign-in page. It says who they are,
   * and the worker uses it for their tasks, so the factory needs no GITLAB_TOKEN.
   * Who may sign up: AF_SIGNUP and AF_SIGNUP_ALLOW, by GitLab username.
   */
  AF_GITLAB_SIGNIN: flag(false),
  /**
   * With AF_GITLAB_SIGNIN: the application ID of an OAuth application registered
   * in GitLab (scope api, not confidential, so it has no secret). The sign-in page
   * then offers "Sign in with GitLab", which goes through GitLab's own sign-in
   * (and so through any SSO in front of it), and nobody makes an access token.
   * Its redirect URI is the web app's address, ending in a slash.
   */
  AF_GITLAB_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  /**
   * Sign-in with a company identity provider (OpenID Connect, e.g. Okta): its
   * issuer, exactly as its tokens name it. With AF_OIDC_CLIENT_ID, the web app
   * sends anyone not signed in to the provider and back, with no button. The
   * provider only says who someone is: the factory reaches the repositories with
   * its own GITLAB_TOKEN. The application is a single-page app (PKCE, no secret);
   * its sign-in redirect URI is the web app's address, ending in a slash.
   */
  AF_OIDC_ISSUER: z.string().url().optional(),
  AF_OIDC_CLIENT_ID: z.string().min(1).optional(),
  /**
   * Comma-separated groups (the provider's `groups` claim) whose members may sign
   * in. Empty: AF_SIGNUP and AF_SIGNUP_ALLOW decide, by email address.
   */
  AF_OIDC_ALLOWED_GROUPS: z.string().default(""),
  /**
   * Encrypts people's provider tokens at rest. Any long random string. Without
   * one, GitLab sign-in makes a key and keeps it in the database: the tokens are
   * then only as private as the database is.
   */
  AF_SECRET_KEY: z.string().min(16).optional(),
  /** `allowlist`: only AF_SIGNUP_ALLOW and people already in the catalog. `open`: anyone. */
  AF_SIGNUP: z.enum(["allowlist", "open"]).default("allowlist"),
  /** Comma-separated GitLab usernames, or email addresses with OIDC sign-in, that may sign up. */
  AF_SIGNUP_ALLOW: z.string().default(""),
  /** Tasks one person may have queued, running or waiting at once. Admins are exempt. */
  AF_USER_MAX_ACTIVE_TASKS: int(5),
  /**
   * Who can look at a task: the person who asked for it, or everyone signed in.
   * Either way only that person can answer, steer, cancel or delete it.
   */
  AF_TASKS_VISIBLE_TO: z.enum(["requester", "everyone"]).default("requester"),
  /** Where the factory keeps its own files (repository mirrors). Relative: to the repo root. */
  AF_DATA_DIR: z.string().default(".agent-factory"),

  // SCM: plain git. The worker pushes branches with this machine's own git
  // credentials (SSH key, credential helper); it opens no merge requests.
  /**
   * Turns a catalog slug into a clone URL, e.g. `git@gitlab.example.com:{slug}.git`.
   * Not needed when slugs are URLs or local paths already.
   */
  AF_SCM_GIT_URL_TEMPLATE: z.string().optional(),
  AF_SCM_GIT_MODE: z.enum(["read-write", "read-only"]).default("read-write"),
  /** The author of the commits the factory pushes. Default: this machine's git identity. */
  AF_SCM_GIT_AUTHOR_NAME: z.string().optional(),
  AF_SCM_GIT_AUTHOR_EMAIL: z.string().optional(),
  /**
   * Comma-separated `git push` options, e.g. `merge_request.create`: GitLab then
   * opens a merge request for each pushed branch, with no token.
   */
  AF_SCM_GIT_PUSH_OPTIONS: z.string().default(""),

  // SCM: GitLab. git for the code (over HTTPS with the token, or over SSH with
  // this machine's key), the API for merge requests.
  /** The instance: gitlab.com or a self-managed one. */
  AF_SCM_GITLAB_URL: z.string().default("https://gitlab.com"),
  AF_SCM_GITLAB_MODE: z.enum(["read-write", "read-only"]).default("read-write"),
  /** A personal, project or group access token with the `api` scope. */
  GITLAB_TOKEN: z.string().optional(),
  /**
   * How a project path becomes a git remote. Default: `<AF_SCM_GITLAB_URL>/{slug}.git`
   * with the token. `git@gitlab.example.com:{slug}.git` uses this machine's SSH key.
   */
  AF_SCM_GITLAB_GIT_URL_TEMPLATE: z.string().optional(),

  // The agent.
  /**
   * `api`: the model loop runs in the worker and calls a model API directly, with
   * the sandbox as its tools; needs the models and a provider key below. `cli`: an
   * agent CLI runs inside the sandbox and does the work there.
   */
  AF_AGENT_ENGINE: z.enum(["cli", "api"]).default("api"),
  /** Which CLI: a known one, or `custom` with AF_AGENT_COMMAND. */
  AF_AGENT_CLI: z.enum(["antigravity", "custom"]).default("antigravity"),
  /**
   * Overrides the preset's command line. It runs in the repository, with the
   * prompt in the file `$AF_PROMPT_FILE` and the model, if any, in `$AF_MODEL`.
   */
  AF_AGENT_COMMAND: z.string().optional(),
  /** The command that continues conversation `$AF_SESSION`. Unset for `custom`: none. */
  AF_AGENT_RESUME_COMMAND: z.string().optional(),
  /** What the command prints: a known event stream, or plain `text`. Default: the preset's. */
  AF_AGENT_OUTPUT: z.enum(["antigravity", "text"]).optional(),
  /** Passed to the CLI as its model. Empty: the CLI's own default. */
  AF_AGENT_MODEL: z.string().optional(),
  AF_AGENT_REVIEWER_MODEL: z.string().optional(),
  /**
   * Environment for the agent's command only, comma-separated: `NAME` copies the
   * worker's value, `NAME=value` sets one. This is where the CLI's model
   * credential goes, e.g. `GEMINI_API_KEY`.
   */
  AF_AGENT_ENV: z.string().default(""),
  /** One invocation of the agent is stopped after this long. */
  AF_AGENT_TIMEOUT_MINUTES: int(60),
  /** Run the agent under a pseudo-terminal, for a CLI that prints nothing without one. */
  AF_AGENT_PTY: flag(false),

  // Models, for AF_AGENT_ENGINE=api. A model name is `provider:model`; a bare name
  // belongs to AF_MODEL_PROVIDER. Each provider needs its key only when a name points at it.
  AF_MODEL_PROVIDER: z.string().default("vertex"),
  ANTHROPIC_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  /**
   * For `vertex:` models (Gemini on Vertex AI): the Google Cloud project and the
   * location, e.g. `global` or `us-central1`. No key: the worker authenticates as
   * the service account it runs as (Application Default Credentials).
   */
  GOOGLE_VERTEX_PROJECT: z.string().optional(),
  GOOGLE_VERTEX_LOCATION: z.string().default("global"),
  AF_AUTHOR_MODEL: z.string().default("gemini-3-pro"),
  AF_REVIEWER_MODEL: z.string().default("gemini-3-pro"),
  AF_MODEL_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),

  // Sandbox: OCI containers
  /** The container CLI: `docker` or `podman`. */
  AF_SANDBOX_RUNTIME: z.string().default("docker"),
  /** For the `cli` engine it must contain the agent CLI: see deploy/sandbox. */
  AF_SANDBOX_IMAGE: z.string().default("node:24-bookworm"),
  AF_SANDBOX_NETWORK: z.string().default("bridge"),
  AF_SANDBOX_MEMORY: z.string().default("3g"),
  AF_SANDBOX_CPUS: z.string().default("2"),
  /**
   * Environment for every command in every sandbox, in the form of AF_AGENT_ENV:
   * what this network needs, e.g. `HTTPS_PROXY,NO_PROXY`. Repository code can read
   * it, so no secrets.
   */
  AF_SANDBOX_ENV: z.string().default(""),
  /**
   * Host files or directories copied into each new sandbox, comma-separated
   * `host-path:/container/path` pairs; `~` is the home directory. For the agent
   * CLI's settings, cloud credentials file or a certificate bundle.
   */
  AF_SANDBOX_FILES: z.string().default(""),
  /**
   * Named volumes mounted into every container sandbox, comma-separated
   * `name:/path/in/container` pairs. For an agent CLI that signs in interactively:
   * `pnpm agent:login` signs in once into the volume and every task finds it there.
   */
  AF_SANDBOX_VOLUMES: z.string().default(""),

  // Where tasks run.
  /**
   * `run`: this worker runs tasks itself, for as long as it lives. `dispatch`: it
   * runs none; for every queued task it starts a runner (AF_RUNNER), so the machine
   * a task needs exists only while the task runs. `once`: it is such a runner: it
   * works until the queue is empty, then exits.
   */
  AF_WORKER_MODE: z.enum(["run", "dispatch", "once"]).default("run"),
  /**
   * What a dispatching worker starts. `cloud-run-job`: an execution of the Cloud
   * Run job AF_RUNNER_CLOUD_RUN_JOB. `process`: a `once` worker as a child process
   * on this machine, for trying the arrangement out.
   */
  AF_RUNNER: z.enum(["cloud-run-job", "process"]).default("cloud-run-job"),
  /** The job, as `projects/<project>/locations/<region>/jobs/<name>`. */
  AF_RUNNER_CLOUD_RUN_JOB: z
    .string()
    .regex(
      /^projects\/[^/]+\/locations\/[^/]+\/jobs\/[^/]+$/,
      "projects/<project>/locations/<region>/jobs/<name>",
    )
    .optional(),
  /**
   * Where a runner's own output is read, with `{id}` for its id: a link on its page
   * on the Containers page. Unset with AF_RUNNER=cloud-run-job: the execution's logs
   * in the Google Cloud console. `none`: no link.
   */
  AF_RUNNER_LOGS_URL: z.string().optional(),
  /** The Cloud Run Admin API, for a network that reaches it at another address. */
  AF_RUNNER_CLOUD_RUN_API: z.string().url().default("https://run.googleapis.com"),
  /** Runners at once. Queued tasks beyond that wait for one to finish. */
  AF_RUNNER_MAX: int(4),
  /** A runner that has not taken a task this long after it was started is started again. */
  AF_RUNNER_START_SECONDS: int(180),

  // Runners without a database ask the service for everything.
  /**
   * On a runner: the service's address, path prefix included, e.g.
   * `https://apps.example.com/agent-factory`. The runner then uses no database
   * setting at all. Workers in another mode ignore it.
   */
  AF_STORE_URL: z.string().url().optional(),
  /** On the service: answer runners that have AF_STORE_URL. */
  AF_RUNNER_API: flag(false),
  /**
   * How a runner proves what it is. Set on both: this shared secret. Unset on both:
   * the Google identity token of the service account the runner runs as, which must
   * be AF_RUNNER_SERVICE_ACCOUNT, or else the service's own.
   */
  AF_RUNNER_TOKEN: z.string().min(24).optional(),
  AF_RUNNER_SERVICE_ACCOUNT: z.string().optional(),
  /** Cloud Run service URL used as the identity token audience for invoking the service. */
  AF_RUNNER_AUDIENCE: z.string().url().optional(),

  /**
   * What a runner is called on the Containers page. Cloud Run names each execution
   * itself; elsewhere whatever starts the runner sets AF_RUNNER_ID.
   */
  AF_RUNNER_ID: z.string().optional(),
  CLOUD_RUN_EXECUTION: z.string().optional(),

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
  /** Branches are `<prefix><TICKET>-<subject>`, or `<prefix><subject>` without a ticket. */
  AF_BRANCH_PREFIX: z.string().default("codi-boxes/"),
  /**
   * A regular expression for the ticket a requester names in a task (AIC-1234).
   * It goes into the branch, and the commit and merge request title as
   * `feat: AIC-1234 - subject`. Default: any Jira key.
   */
  AF_TICKET_PATTERN: z.string().optional(),

  /**
   * A directory with the built web app (`pnpm --filter @af/web build`). When set,
   * the API serves it on its own port, so one service is the whole factory.
   */
  AF_WEB_DIR: z.string().optional(),
  /**
   * The path the web app is reached under, e.g. `/agent-factory`, when a load
   * balancer in front gives this service a path prefix and strips it again.
   */
  AF_WEB_BASE_PATH: z.string().optional(),

  /** Apply pending migrations and sync the catalog file when the API starts. */
  AF_AUTO_MIGRATE: flag(true),
  /** Remove sandboxes left behind by crashed workers once they are this old. */
  AF_SANDBOX_ORPHAN_MINUTES: int(120),

  LOG_LEVEL: z.string().default("info"),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  const profile = envSchema.shape.AF_PROFILE.parse(cleaned["AF_PROFILE"]);
  // The profile fills in only what was not set.
  const cloudSql = cleaned["AF_CLOUD_SQL_INSTANCE"];
  const env = envSchema.parse({
    ...PROFILES[profile],
    ...(cloudSql && {
      AF_DB_NAME: "codi_boxes",
      AF_DB_AUTH: "gcp-iam",
      AF_AUTO_MIGRATE: "false",
      AF_WORKER_MODE: "dispatch",
      AF_RUNNER_API: "true",
    }),
    ...cleaned,
  });
  if (cloudSql) {
    if (
      env.AF_DB_AUTH !== "gcp-iam" ||
      cleaned["DATABASE_URL"] ||
      env.AF_DB_HOST ||
      !/^(false|0)$/i.test(cleaned["AF_DB_EMBEDDED"] ?? "false")
    ) {
      throw new Error(
        "AF_CLOUD_SQL_INSTANCE requires IAM, no DATABASE_URL or AF_DB_HOST, and AF_DB_EMBEDDED=false.",
      );
    }
    if (
      !env.AF_DB_USER?.match(/^[a-z0-9-]+@[a-z0-9-]+[.]iam$/) ||
      !env.AF_DB_NAME?.match(/^[a-z_][a-z0-9_]{0,62}$/)
    ) {
      throw new Error(
        "Set AF_DB_USER to the IAM database user (account@project.iam) and AF_DB_NAME to the database.",
      );
    }
    if (!env.AF_DB_SCHEMA?.match(/^(?!public$|pg_|information_schema$)[a-z_][a-z0-9_]{0,62}$/)) {
      throw new Error("Set AF_DB_SCHEMA to a dedicated, non-system schema for Cloud SQL.");
    }
    if (
      env.AF_AUTO_MIGRATE ||
      env.AF_WORKER_MODE !== "dispatch" ||
      !env.AF_RUNNER_API ||
      env.AF_RUNNER !== "cloud-run-job" ||
      new URL(env.AF_RUNNER_CLOUD_RUN_API).protocol !== "https:" ||
      env.AF_RUNNER_TOKEN ||
      env.AF_STORE_URL ||
      env.AF_AUTH_PROVIDER !== "token" ||
      env.AF_TASKS_VISIBLE_TO !== "requester"
    ) {
      throw new Error(
        "Cloud SQL requires separate migrations, token auth, requester visibility and dispatch to Cloud Run jobs using Google identity.",
      );
    }
  }
  return env;
}

/** `NAME` (copied from `source`) and `NAME=value` entries, comma-separated, as a record. */
export function parseEnvList(
  spec: string,
  source: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of spec.split(/[,\n]/)) {
    const item = entry.trim();
    if (!item) continue;
    const equals = item.indexOf("=");
    const name = equals < 0 ? item : item.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`"${name}" is not a valid environment variable name.`);
    }
    const value = equals < 0 ? source[name] : item.slice(equals + 1);
    // A name with nothing behind it is left out, not passed along empty.
    if (value !== undefined && value !== "") result[name] = value;
  }
  return result;
}

/** `host-path:/container/path` pairs, comma-separated. `~` is the home directory. */
export function parseFileList(spec: string, base: string = process.cwd()): CopiedFile[] {
  const files: CopiedFile[] = [];
  for (const entry of spec.split(/[,\n]/)) {
    const item = entry.trim();
    if (!item) continue;
    // The container path is absolute and comes last, so a drive letter's colon is no trouble.
    const match = /^(.+):(\/[^:]*)$/.exec(item);
    if (!match?.[1] || !match[2]) {
      throw new Error(
        `"${item}" is not a host-path:/container/path pair (the container path must be absolute).`,
      );
    }
    const host = match[1].replace(/^~(?=$|[\\/])/, homedir());
    files.push({ source: isAbsolute(host) ? host : resolve(base, host), target: match[2] });
  }
  return files;
}

export interface CopiedFile {
  source: string;
  target: string;
}

/** The repository root (where pnpm-workspace.yaml is), or the working directory. */
export function projectRoot(start: string = process.cwd()): string {
  const marker = findUp("pnpm-workspace.yaml", start);
  return marker ? dirname(marker) : resolve(start);
}

/** AF_DATA_DIR as an absolute path. */
export function resolveDataDir(env: Pick<Env, "AF_DATA_DIR">, start?: string): string {
  return isAbsolute(env.AF_DATA_DIR)
    ? env.AF_DATA_DIR
    : resolve(projectRoot(start), env.AF_DATA_DIR);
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

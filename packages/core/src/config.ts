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
import { DEFAULT_CONTEXT_BUDGET, EFFORTS } from "./domain";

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
  sandboxImage: z.string().optional(),
  readOnly: z.boolean().default(false),
});

const tlaConfigSchema = z.object({
  key: z.string().regex(/^[A-Z]{3}$/, "a TLA key is exactly three upper-case letters"),
  name: z.string().min(1),
  description: z.string().default(""),
  scmProvider: z.string().optional(),
  authorModel: z.string().optional(),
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
const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");
const flag = (fallback: boolean) => bool.default(fallback);
/** An address of the site this app is served under, exactly as its Okta client has it registered. */
const registeredRedirect = z.string().refine((value) => {
  const url = URL.parse(value);
  return (
    url?.protocol === "https:" && (value === url.origin || value === url.origin + url.pathname)
  );
}, "Expected an HTTPS address without a query or fragment.");

/**
 * A profile is a set of defaults, chosen with AF_PROFILE. It changes nothing that
 * is set explicitly: every variable below still wins over its profile's value.
 *
 *   cloud  The deployed factory, and the default: API tokens and OIDC or GitLab sign-in,
 *          sandboxes from AF_SANDBOX_PROVIDER.
 *   local  One machine: no sign-in, sandboxes
 *          in Podman (or Docker) from the image `pnpm sandbox:build` makes.
 *
 * The catalog selects git or gitlab per TLA. Local users can also select github.
 */
export const PROFILES = {
  cloud: {},
  local: {
    AF_AUTH_PROVIDER: "local",
    AF_GITHUB_ENABLED: "true",
    AF_GITLAB_ENABLED: "false",
    AF_JIRA_DEMO: "true",
    AF_SANDBOX_PROVIDER: "docker",
    AF_SANDBOX_RUNTIME: "podman",
    AF_SANDBOX_IMAGE: "agent-factory-sandbox:latest",
  },
} as const satisfies Record<string, Record<string, string>>;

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
   * `token`: API tokens, and OIDC or GitLab sign-in when configured below. `local`: everyone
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
   * Where commands run. `docker`: containers on this machine, through
   * AF_SANDBOX_RUNTIME. `process`: directories and child processes inside the
   * calling process's own container, for a deployment that cannot start
   * containers (docs/cloud-run.md); that container is then the only boundary.
   * `cloud-run`: Cloud Run sandboxes, started from a sandbox template by a
   * service deployed with the sandbox launcher.
   */
  AF_SANDBOX_PROVIDER: z.enum(["docker", "process", "cloud-run"]).default("docker"),
  /**
   * With `cloud-run`: one sandbox template for every sandbox, by name. Unset:
   * the chat's toolchain picks the template named `node`, `python`, `dotnet`,
   * `rust`, `go` or `universal`, and the service must declare all six.
   */
  AF_SANDBOX_CLOUD_RUN_TEMPLATE: z.string().min(1).optional(),
  /**
   * With `cloud-run`: whether sandboxes get outbound network. It is all or
   * nothing: every address the service can reach, internal ones included.
   */
  AF_SANDBOX_CLOUD_RUN_EGRESS: flag(false),
  /**
   * Whether a chat can run shell commands in its repository. Unset: yes with
   * `docker` and `cloud-run`, no with `process`, where a chat's commands would run inside the
   * service's own container, with its network and identity. `true` accepts
   * that for a development deployment and needs AF_DEPLOYMENT_ENV=dev.
   */
  AF_CHAT_SHELL: bool.optional(),
  /** Whether a chat can read public web pages. They are fetched by the service. */
  AF_CHAT_WEB: flag(true),
  /**
   * Whether those pages may go through the service's own proxy. The proxy resolves
   * the host itself, so it, not this service, has the final say on what is reachable.
   * Off: chats behind a proxy get no web pages.
   */
  AF_CHAT_WEB_PROXY: flag(false),
  /**
   * Whether a chat opens the pull or merge request itself when the requester's own
   * message asks for one. Off: it always waits for the button under the answer.
   */
  AF_CHAT_AUTO_PUBLISH: flag(true),
  /**
   * Sub-agents one chat may have working at once. Each runs as its own chat turn, so
   * AF_CONVERSATION_MAX still bounds how many run together. 0 turns sub-agents off.
   */
  AF_CHAT_SUBAGENTS: z.coerce.number().int().min(0).max(16).default(6),
  /**
   * Minutes between looks at the open pull or merge requests of the projects people use,
   * for the suggestions under a new chat. A model reads only what changed. 0 turns them off.
   */
  AF_SUGGESTIONS_MINUTES: z.coerce.number().int().min(0).max(1440).default(2),
  /** Names the deployment. Only `dev` may run chat commands without a container. */
  AF_DEPLOYMENT_ENV: z.string().optional(),
  /** Chat workspaces kept at once. Also how many chat commands run at once. */
  AF_CHAT_WORKSPACES: int(8),
  /** An unused chat workspace is removed after this long. Its draft stays saved. */
  AF_CHAT_WORKSPACE_IDLE_MINUTES: int(30),

  /**
   * People sign in by giving the API a GitLab access token of their own (api
   * scope): `af login --token <it>`, or the sign-in page. It says who they are,
   * and the service uses it for their chats, so the factory needs no GITLAB_TOKEN.
   * Who may sign up: AF_SIGNUP and AF_SIGNUP_ALLOW, by GitLab username.
   * Not together with AF_OIDC_ISSUER, where GitLab is a plugin.
   */
  AF_GITLAB_SIGNIN: flag(false),
  /**
   * People sign in some other way, and connect a GitLab account of their own under
   * Settings → Plugins. The service uses it for their chats, as with AF_GITLAB_SIGNIN.
   * Connecting one needs AF_GITLAB_OAUTH_CLIENT_ID.
   * Unset: on, unless people sign in with GitLab or GITLAB_TOKEN does the GitLab work.
   */
  AF_GITLAB_PLUGIN: bool.optional(),
  AF_GITHUB_ENABLED: flag(false),
  AF_GITLAB_ENABLED: flag(true),
  /**
   * With AF_GITLAB_SIGNIN or AF_GITLAB_PLUGIN: the application ID of an OAuth
   * application registered in GitLab (scope api, not confidential, so it has no
   * secret). Signing in or connecting then goes through GitLab's own sign-in (and so
   * through any SSO in front of it), and nobody makes an access token. The plugin has
   * no other way to connect.
   * Its redirect URI is the web app's address, ending in a slash.
   */
  AF_GITLAB_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  /**
   * Sign-in with a company identity provider (OpenID Connect, e.g. Okta): its
   * issuer, exactly as its tokens name it. With AF_OIDC_CLIENT_ID, the web app
   * sends anyone not signed in to the provider and back, with no button. The
   * provider only says who someone is: GitLab is a plugin that each person connects,
   * or the factory's own GITLAB_TOKEN. The application is a single-page app (PKCE, no
   * secret); its sign-in redirect URI is the web app's address, ending in a slash.
   */
  AF_OIDC_ISSUER: z.string().url().optional(),
  AF_OIDC_CLIENT_ID: z.string().min(1).optional(),
  /**
   * For an Okta application that belongs to the site this app is served under, such as
   * https://app.example.com/login/callback for an app at https://app.example.com/boxes/: the
   * redirect URI it already has. Okta then hands its answer to this app's page by web messaging and never
   * loads that address, so neither the application nor the other site changes.
   */
  AF_OIDC_REDIRECT_URI: registeredRedirect.optional(),
  /**
   * Comma-separated groups (the provider's `groups` claim) whose members may sign
   * in. Empty: AF_SIGNUP and AF_SIGNUP_ALLOW decide, by email address.
   */
  AF_OIDC_ALLOWED_GROUPS: z.string().default(""),
  /**
   * Encrypts people's provider tokens at rest. Any long random string. Without
   * one, the API makes a key and keeps it in the database: the tokens are then only
   * as private as the database is.
   */
  AF_SECRET_KEY: z.string().min(16).optional(),
  /** `allowlist`: only AF_SIGNUP_ALLOW and people already in the catalog. `open`: anyone. */
  AF_SIGNUP: z.enum(["allowlist", "open"]).default("allowlist"),
  /** Comma-separated GitLab usernames, or email addresses with OIDC sign-in, that may sign up. */
  AF_SIGNUP_ALLOW: z.string().default(""),
  /** Chats one person may have queued or running at once. Admins are exempt. */
  AF_USER_MAX_ACTIVE_TASKS: int(5),
  /** Personal reviews include CI and on-demand traces. Write actions follow the SCM policy. */
  AF_GITLAB_REVIEWS: flag(false),
  AF_CONVERSATION_MAX: int(8),
  /** Trusted API-side base URL, or its full /chat/stream endpoint. Omit to disable. */
  AF_CODEBASE_ANALYST_URL: z.string().trim().min(1).optional(),
  AF_CODEBASE_ANALYST_SECRET_KEY: z.string().min(16).optional(),
  AF_CODEBASE_ANALYST_OIDC_ISSUER: z.string().url().optional(),
  AF_CODEBASE_ANALYST_OIDC_CLIENT_ID: z.string().trim().min(1).optional(),
  /** Exact redirect URI of an existing same-origin Okta SPA registration. */
  AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI: registeredRedirect.optional(),
  AF_CODEBASE_ANALYST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180000).default(60000),
  /**
   * Lets the agent look things up in the codebase index: what is known beforehand about all
   * repositories of a group. It is there once the job in apps/codebase-index has filled it.
   */
  AF_CODEBASE_INDEX: flag(true),
  /** The schema with its tables, apart from the factory's. The job makes it. */
  AF_CODEBASE_INDEX_DB_SCHEMA: z.string().default("codebase_index"),
  /** The job's database user, when that one may not make the schema: the API makes it at its start. */
  AF_CODEBASE_INDEX_WRITER: z.string().optional(),
  /**
   * The job on Cloud Run, as `projects/<project>/locations/<region>/jobs/<name>`. Lets the admin app
   * of this service start it, for which its account needs the right. Empty: only its schedule does.
   */
  AF_CODEBASE_INDEX_JOB: z
    .string()
    .regex(
      /^projects\/[^/\s]+\/locations\/[^/\s]+\/jobs\/[^/\s:]+$/,
      "Expected projects/<project>/locations/<region>/jobs/<name>.",
    )
    .optional(),
  /** Where commits are fetched and built, and process sandboxes live. Relative: to the repo root. */
  AF_DATA_DIR: z.string().default(".agent-factory"),

  // SCM: plain git, for repositories on this machine. It pushes branches and opens no requests.
  // The two settings after the first also hold for GitHub, and the author for GitLab as well.
  /**
   * Maps a catalog name to a path or file URL, as in `/srv/repositories/{slug}.git`. Not needed
   * where the slugs are paths already.
   */
  AF_SCM_GIT_URL_TEMPLATE: z.string().optional(),
  AF_SCM_GIT_MODE: z.enum(["read-write", "read-only"]).default("read-write"),
  /** The author of the commits the factory pushes. Default: this machine's git identity. */
  AF_SCM_GIT_AUTHOR_NAME: z.string().optional(),
  AF_SCM_GIT_AUTHOR_EMAIL: z.string().optional(),

  // SCM: GitLab. git for the code, the API for everything else.
  /** The instance: gitlab.com or a self-managed one. */
  AF_SCM_GITLAB_URL: z.string().default("https://gitlab.com"),
  /**
   * Only offer GitLab projects under these groups, subgroups included. Comma-separated
   * full paths. Empty: every project the token can see. This narrows what is listed;
   * it grants and denies nothing.
   */
  AF_SCM_GITLAB_GROUPS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((group) => group.trim().replace(/^\/+|(?:\/+\**)+$/g, ""))
        .filter(Boolean),
    ),
  AF_SCM_GITLAB_MODE: z.enum(["read-write", "read-only"]).default("read-write"),
  /** A personal, project or group access token with the `api` scope. */
  GITLAB_TOKEN: z.string().optional(),
  /**
   * How a project path becomes a git remote. Default: `<AF_SCM_GITLAB_URL>/{slug}.git`
   * with the token. `git@gitlab.example.com:{slug}.git` fetches with this machine's SSH key.
   * Nothing can be published while this is set.
   */
  AF_SCM_GITLAB_GIT_URL_TEMPLATE: z.string().optional(),

  // Models for Pi and service-side titles. A name is `provider:model`; a bare name
  // belongs to AF_MODEL_PROVIDER. Each provider needs its key only when a name points at it.
  AF_AVAILABLE_MODELS: z
    .string()
    .optional()
    .transform((value) => [
      ...new Set(
        value
          ?.split(/[,\n]/)
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ]),
  AF_DEFAULT_MODEL: z.string().trim().min(1).optional(),
  AF_MODEL_PROVIDER: z.string().default("vertex"),
  ANTHROPIC_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  /** Only for dictation: `openai:` names a transcription model, not a chat model. */
  OPENAI_API_KEY: z.string().optional(),
  /**
   * For `vertex:` models (Gemini or Claude on Vertex AI): the Google Cloud project and the
   * location, e.g. `global` or `us-central1`. No key: the service authenticates as
   * the service account it runs as (Application Default Credentials).
   */
  GOOGLE_VERTEX_PROJECT: z.string().optional(),
  GOOGLE_VERTEX_LOCATION: z.string().default("global"),
  AF_AUTHOR_MODEL: z.string().default("gemini-3-pro"),
  /** Defaults to the chat model or the team's author model. "off" skips naming. */
  AF_TITLE_MODEL: z.string().optional(),
  /** Judges what is new on open requests. Defaults to AF_AUTHOR_MODEL. */
  AF_SUGGESTION_MODEL: z.string().optional(),
  AF_MODEL_EFFORT: z.enum(EFFORTS).default("medium"),

  // Dictation
  /**
   * The live speech-to-text model behind the chat box's microphone, as `provider:model`:
   * `vertex:gemini-transcribe-live-1`, `google:gemini-transcribe-live-1` or
   * `openai:gpt-live-transcribe`. Unset: no microphone. People's voices go to that provider.
   */
  AF_TRANSCRIPTION_MODEL: z.string().trim().min(1).optional(),
  /**
   * Where Vertex AI transcribes. Its transcription models run in these two multi-regions only,
   * not in `global`. Unset: `eu` when GOOGLE_VERTEX_LOCATION is in Europe, otherwise `us`.
   */
  AF_TRANSCRIPTION_LOCATION: z.enum(["us", "eu"]).optional(),
  /**
   * A fast chat model that removes filler words and applies spoken corrections, such as
   * `anthropic:claude-haiku-5-5`. For OpenAI, whose transcript is verbatim. Gemini cleans up itself.
   */
  AF_TRANSCRIPTION_CLEANUP_MODEL: z.string().trim().min(1).optional(),

  // Sandbox: OCI containers
  /** The container CLI: `docker` or `podman`. */
  AF_SANDBOX_RUNTIME: z.string().default("docker"),
  AF_SANDBOX_IMAGE: z.string().default("node:24-bookworm"),
  // Only operators supply images. A saved environment selects a toolchain, never a URL.
  AF_ENVIRONMENT_NODE_IMAGE: z.string().min(1).optional(),
  AF_ENVIRONMENT_PYTHON_IMAGE: z.string().min(1).optional(),
  AF_ENVIRONMENT_DOTNET_IMAGE: z.string().min(1).optional(),
  AF_ENVIRONMENT_RUST_IMAGE: z.string().min(1).optional(),
  AF_ENVIRONMENT_GO_IMAGE: z.string().min(1).optional(),
  AF_ENVIRONMENT_UNIVERSAL_IMAGE: z.string().min(1).optional(),
  AF_SANDBOX_NETWORK: z.string().default("bridge"),
  AF_SANDBOX_MEMORY: z.string().default("3g"),
  AF_SANDBOX_CPUS: z.string().default("2"),
  /**
   * Environment for every command in every sandbox, comma-separated NAME or NAME=value pairs for
   * what this network needs, e.g. `HTTPS_PROXY,NO_PROXY`. Repository code can read
   * it, so no secrets.
   */
  AF_SANDBOX_ENV: z.string().default(""),
  /**
   * Host files or directories copied into each new sandbox, comma-separated
   * `host-path:/container/path` pairs. Use only non-secret files such as a certificate bundle.
   */
  AF_SANDBOX_FILES: z.string().default(""),
  /**
   * Named volumes mounted into every container sandbox, comma-separated
   * `name:/path/in/container` pairs. Repository code can read and change them.
   */
  AF_SANDBOX_VOLUMES: z.string().default(""),

  // Chat recovery and setup limits
  AF_WORKER_MAX_ATTEMPTS: int(3),
  AF_CONTEXT_BUDGET: int(DEFAULT_CONTEXT_BUDGET),
  AF_VERIFY_TIMEOUT_SECONDS: int(300),
  /** A regular expression for the ticket that starts a chat's title. Default: any Jira key. */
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
  /**
   * Serves the admin app under /admin, after the base path. Everyone who is signed in sees there how
   * chats, auto review and the codebase index are doing, the names of all repositories included.
   */
  AF_ADMIN_ENABLED: flag(false),

  /** Apply pending migrations and sync the catalog file when the API starts. */
  AF_AUTO_MIGRATE: flag(true),
  AF_JIRA_DEMO: flag(false),
  AF_JIRA_PLUGIN_MODE: z.enum(["cloud", "demo"]).default("cloud"),
  /** Per-user Jira Cloud OAuth, independent of the sample board. */
  AF_JIRA_CLIENT_ID: z.string().trim().min(1).optional(),
  AF_JIRA_CLIENT_SECRET: z.string().trim().min(1).optional(),
  AF_JIRA_REDIRECT_URI: z.string().optional(),
  AF_JIRA_SITE: z.string().optional(),

  /** The FullStory organization that hears which features people use in the web app. Unset: none does. */
  AF_FULLSTORY_ORG_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]+$/, "AF_FULLSTORY_ORG_ID must be a FullStory organization ID.")
    .optional(),

  // Braintrust: traces of what the agent does (docs/braintrust.md)
  /** The project that gets them. Unset: nothing is sent, whatever else is set. */
  AF_BRAINTRUST_PROJECT: z.string().trim().min(1).optional(),
  /**
   * Also sends what people write, what models answer and what tools read. Otherwise only names,
   * numbers and how things ended.
   */
  AF_BRAINTRUST_CONTENT: flag(false),
  BRAINTRUST_API_KEY: z.string().trim().min(1).optional(),
  /** The API of the data plane: another one in the EU, or in a company's own cloud. */
  BRAINTRUST_API_URL: z.url({ protocol: /^https?$/ }).default("https://api.braintrust.dev"),
  /** Only for a key that belongs to several organizations. */
  BRAINTRUST_ORG_NAME: z.string().trim().min(1).optional(),

  LOG_LEVEL: z.string().default("info"),
});

export type Env = z.infer<typeof envSchema>;

/** Settings an earlier version read. Starting with one set would silently change what a chat may do. */
const RETIRED = [
  "AF_GITLAB_CI_TRACES",
  "AF_GITLAB_CI",
  "AF_GITLAB_REVIEW_FIXES",
  "AF_GITLAB_DISCUSSIONS",
  "AF_CONVERSATION_EXECUTION",
  "AF_CONVERSATION_EDITS",
  "AF_CONVERSATION_PUBLICATION",
  "AF_GITLAB_DRAFTS_ONLY",
  "AF_DEV_PROCESS_COMMAND_REPOS",
  "AF_PUBLIC_DEPENDENCIES",
  "AF_AUTOMATIC_SERVICES",
  "AF_PNPM_MIRROR_POLICY",
  "AF_PREPARED_CACHE_HOURS",
  "AF_PREPARED_CACHE_MAX",
  "AF_PREPARED_CACHE_BUCKET",
];

export interface ChatCapabilities {
  /** Chats run shell commands. Reading, editing and publishing never need a shell. */
  shell: boolean;
  /** Those commands run beside the service itself, not in a container of their own. */
  unisolated: boolean;
  /** Chats read public web pages. */
  web: boolean;
  /** Opens the request when the requester's message asks for one, without the button. */
  autoPublish: boolean;
  /** Code hosts this deployment can push a chat's draft to. */
  publishes: string[];
}

/**
 * What a chat can do here, worked out in one place from the settings that already
 * describe the deployment. Commands run in containers by default. With the process
 * provider they would share the service's files, network and credentials, so that
 * takes AF_CHAT_SHELL=true.
 */
export function chatCapabilities(
  env: Pick<
    Env,
    | "AF_CHAT_SHELL"
    | "AF_CHAT_WEB"
    | "AF_CHAT_AUTO_PUBLISH"
    | "AF_SANDBOX_PROVIDER"
    | "AF_PROFILE"
    | "AF_AUTH_PROVIDER"
    | "AF_GITHUB_ENABLED"
    | "AF_GITLAB_ENABLED"
    | "AF_SCM_GIT_MODE"
    | "AF_SCM_GITLAB_MODE"
    | "AF_SCM_GITLAB_GIT_URL_TEMPLATE"
  >,
): ChatCapabilities {
  const shell = env.AF_CHAT_SHELL ?? env.AF_SANDBOX_PROVIDER !== "process";
  const git = env.AF_SCM_GIT_MODE === "read-write";
  return {
    shell,
    unisolated: shell && env.AF_SANDBOX_PROVIDER === "process",
    web: env.AF_CHAT_WEB,
    autoPublish: env.AF_CHAT_AUTO_PUBLISH,
    publishes: [
      ...(git ? ["git"] : []),
      // The GitHub CLI's account is this machine's user.
      ...(git && usesMachineGitHub(env) ? ["github"] : []),
      // A push needs GitLab's own address, not another one its repositories are fetched from.
      ...(env.AF_GITLAB_ENABLED &&
      env.AF_SCM_GITLAB_MODE === "read-write" &&
      !env.AF_SCM_GITLAB_GIT_URL_TEMPLATE
        ? ["gitlab"]
        : []),
    ],
  };
}

/**
 * Whether GitHub work is done with the GitHub CLI's account on this machine. Only its one user
 * may use it, so never where people sign in.
 */
export const usesMachineGitHub = (
  env: Pick<Env, "AF_PROFILE" | "AF_AUTH_PROVIDER" | "AF_GITHUB_ENABLED">,
): boolean =>
  env.AF_PROFILE === "local" && env.AF_AUTH_PROVIDER === "local" && env.AF_GITHUB_ENABLED;

/**
 * Whether GitLab work is done with an account of each person's own, from their sign-in or the
 * plugin. A missing one must never fall back to GITLAB_TOKEN, which others share.
 */
export const usesPersonalGitLab = (
  env: Pick<Env, "AF_GITLAB_SIGNIN" | "AF_GITLAB_PLUGIN">,
): boolean => env.AF_GITLAB_SIGNIN || !!env.AF_GITLAB_PLUGIN;

/** Checks the settings of the Jira plugin and its board, and fills in what follows from them. */
function settleJira(env: Env, given: Record<string, string | undefined>) {
  // Preserve configured OAuth deployments and the standalone board flag. An
  // explicit mode also sets board visibility unless the operator overrides it.
  if (given.AF_JIRA_PLUGIN_MODE === undefined) {
    if (env.AF_PROFILE === "local" && env.AF_JIRA_DEMO && !env.AF_JIRA_CLIENT_ID)
      env.AF_JIRA_PLUGIN_MODE = "demo";
  } else if (given.AF_JIRA_DEMO === undefined) {
    env.AF_JIRA_DEMO = env.AF_JIRA_PLUGIN_MODE === "demo";
  }
  if (env.AF_JIRA_PLUGIN_MODE === "demo" && !env.AF_JIRA_DEMO)
    throw new Error("AF_JIRA_PLUGIN_MODE=demo requires the board. Remove AF_JIRA_DEMO=false.");
  if (
    !env.AF_JIRA_CLIENT_ID &&
    !env.AF_JIRA_CLIENT_SECRET &&
    !env.AF_JIRA_REDIRECT_URI &&
    !env.AF_JIRA_SITE
  )
    return;
  if (!env.AF_JIRA_CLIENT_ID || !env.AF_JIRA_CLIENT_SECRET || !env.AF_JIRA_REDIRECT_URI)
    throw new Error(
      "Set AF_JIRA_CLIENT_ID, AF_JIRA_CLIENT_SECRET and AF_JIRA_REDIRECT_URI together.",
    );
  const callback = URL.parse(env.AF_JIRA_REDIRECT_URI);
  if (
    !callback ||
    (callback.protocol !== "https:" &&
      !(
        callback.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname)
      )) ||
    callback.username ||
    callback.password ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*v1\/plugins\/jira\/callback$/.test(callback.pathname) ||
    env.AF_JIRA_REDIRECT_URI !== callback.origin + callback.pathname
  )
    throw new Error(
      "AF_JIRA_REDIRECT_URI must be an HTTPS callback ending in /v1/plugins/jira/callback. HTTP is allowed on loopback.",
    );
  if (env.AF_JIRA_SITE) {
    const site = URL.parse(env.AF_JIRA_SITE);
    if (site?.protocol !== "https:" || ![site.origin, site.origin + "/"].includes(env.AF_JIRA_SITE))
      throw new Error("AF_JIRA_SITE must be an HTTPS origin.");
    env.AF_JIRA_SITE = site.origin;
  }
}

/** Checks the settings of Codebase Analyst, and completes its address. */
function settleAnalyst(env: Env) {
  const base = env.AF_CODEBASE_ANALYST_URL;
  if (!base) return;
  const url = URL.parse(base);
  if (!url || url.protocol !== "https:" || url.username || url.password || /[?#\\\s]/.test(base))
    throw new Error(
      "AF_CODEBASE_ANALYST_URL must be an HTTPS service URL without credentials, query or fragment.",
    );
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/chat/stream") ? path : path + "/chat/stream";
  env.AF_CODEBASE_ANALYST_URL = url.href;
  const issuer = env.AF_CODEBASE_ANALYST_OIDC_ISSUER;
  if (
    !issuer?.startsWith("https://") ||
    /[?#@\\\s]/.test(issuer) ||
    !env.AF_CODEBASE_ANALYST_OIDC_CLIENT_ID ||
    !(env.AF_CODEBASE_ANALYST_SECRET_KEY ?? env.AF_SECRET_KEY)
  )
    throw new Error(
      "Codebase Analyst needs an HTTPS AF_CODEBASE_ANALYST_OIDC_ISSUER, AF_CODEBASE_ANALYST_OIDC_CLIENT_ID and AF_CODEBASE_ANALYST_SECRET_KEY or AF_SECRET_KEY.",
    );
  if (
    env.AF_AUTH_PROVIDER !== "token" ||
    !(env.AF_OIDC_ISSUER || (env.AF_GITLAB_ENABLED && env.AF_GITLAB_SIGNIN))
  )
    throw new Error("Codebase Analyst requires that people sign in, with OIDC or GitLab.");
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  // Do not silently route prompts through a default provider on a stale deployment.
  if (
    Object.keys(cleaned).some((key) => key.startsWith("AF_AGENT_") && cleaned[key] !== undefined)
  ) {
    throw new Error(
      "Remove retired AF_AGENT_* settings and configure chat model access with AF_AUTHOR_MODEL. See docs/pi-sdk.md.",
    );
  }
  const retired = RETIRED.filter((key) => cleaned[key] !== undefined);
  if (retired.length) {
    throw new Error(
      `Remove the retired setting${retired.length > 1 ? "s" : ""} ${retired.join(", ")}. Use AF_GITLAB_REVIEWS for reviews and AF_CHAT_SHELL for commands. Publishing follows the host write policy. See docs/workspace-chat.md.`,
    );
  }
  const profile = envSchema.shape.AF_PROFILE.parse(cleaned["AF_PROFILE"]);
  // The profile fills in only what was not set.
  const env = envSchema.parse({ ...PROFILES[profile], ...cleaned });
  settleJira(env, cleaned);
  settleAnalyst(env);
  if (!env.AF_OIDC_ISSUER !== !env.AF_OIDC_CLIENT_ID)
    throw new Error("AF_OIDC_ISSUER and AF_OIDC_CLIENT_ID go together: set both, or neither.");
  if (env.AF_OIDC_REDIRECT_URI && !env.AF_OIDC_ISSUER)
    throw new Error("AF_OIDC_REDIRECT_URI needs AF_OIDC_ISSUER and AF_OIDC_CLIENT_ID.");
  // Host gh credentials are only usable by the single-user local service.
  if (env.AF_PROFILE !== "local" || env.AF_AUTH_PROVIDER !== "local") env.AF_GITHUB_ENABLED = false;
  if (!env.AF_GITLAB_ENABLED) {
    env.AF_GITLAB_SIGNIN = false;
    env.AF_GITLAB_PLUGIN = false;
    delete env.AF_GITLAB_OAUTH_CLIENT_ID;
    delete env.GITLAB_TOKEN;
  }
  if (env.AF_GITLAB_SIGNIN && (env.AF_OIDC_ISSUER || env.AF_GITLAB_PLUGIN))
    throw new Error(
      "People sign in one way: with AF_OIDC_ISSUER, GitLab is a plugin. Replace AF_GITLAB_SIGNIN=true with AF_GITLAB_PLUGIN=true, or remove the other settings.",
    );
  env.AF_GITLAB_PLUGIN ??= !env.AF_GITLAB_SIGNIN && !env.GITLAB_TOKEN;
  if (env.AF_GITLAB_OAUTH_CLIENT_ID && !usesPersonalGitLab(env))
    throw new Error(
      "AF_GITLAB_OAUTH_CLIENT_ID needs AF_GITLAB_PLUGIN=true or AF_GITLAB_SIGNIN=true.",
    );
  if (env.AF_CHAT_SHELL && env.AF_SANDBOX_PROVIDER === "process" && env.AF_DEPLOYMENT_ENV !== "dev")
    throw new Error(
      "AF_CHAT_SHELL=true with AF_SANDBOX_PROVIDER=process runs chat commands inside the service itself. That is accepted only for a development deployment: set AF_DEPLOYMENT_ENV=dev, or use a container sandbox.",
    );
  const models = env.AF_AVAILABLE_MODELS;
  if (env.AF_DEFAULT_MODEL && !models.includes(env.AF_DEFAULT_MODEL)) {
    throw new Error("AF_DEFAULT_MODEL must be listed in AF_AVAILABLE_MODELS.");
  }
  env.AF_DEFAULT_MODEL ??= models[0];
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

const PROXY = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
/** What Node.js reads when it starts, and never again. */
const READ_AT_START = [
  ...PROXY,
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
];

/**
 * The environment to start Node.js again with, so that its requests take the proxy and trust the
 * certificates that only `.env` names. Undefined: it was started with all of them.
 */
export function restartEnv(
  started: Record<string, string | undefined>,
  loaded: Record<string, string | undefined>,
): Record<string, string | undefined> | undefined {
  const env = { ...loaded };
  // A proxy is there to be used. NODE_USE_ENV_PROXY=0 says otherwise.
  if (PROXY.some((name) => env[name])) env.NODE_USE_ENV_PROXY ??= "1";
  return READ_AT_START.some((name) => env[name] !== started[name]) ? env : undefined;
}

/**
 * Loads `.env` for a program that has to reach other hosts, before it does anything else. If Node.js
 * needed a setting in it at its start, this process begins again in place, with the same ID.
 */
export function loadDotEnvAtStart(): void {
  const started = { ...process.env };
  loadDotEnv();
  const env = restartEnv(started, process.env);
  // Windows cannot do this. There, set them in the shell.
  if (env && process.platform !== "win32")
    process.execve?.(
      process.execPath,
      [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
      env,
    );
}

/** Absolute paths pass through; relative ones are looked up from the working directory upward. */
export function resolveConfigPath(path: string, start: string = process.cwd()): string | null {
  if (isAbsolute(path)) return existsSync(path) ? path : null;
  return findUp(path, start);
}

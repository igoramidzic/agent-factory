import { createGitHubConnect } from "./github";
import { spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import {
  createMachineMonitor,
  jiraPersonalGitLab,
  loadDotEnv,
  loadEnv,
  projectRoot,
  resolveConfigPath,
} from "@af/core";
import {
  PgStore,
  PgJiraDemo,
  appliedMigrations,
  createPool,
  gcpServiceAccountEmail,
  migrate,
  poolOptions,
  resolveSecretKey,
} from "@af/db";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { createModelRegistry } from "@af/models";
import { readGitIdentity } from "@af/scm-git";
import { createGitLabDirectory, currentGitLabToken } from "@af/scm-gitlab";
import { parseAllowList } from "./allow-list";
import { createSideChats } from "./side-chats";
import { startConversations } from "./conversations";
import { conversationRepositories } from "./repositories";
import { buildApp } from "./app";
import { TOKEN_PREFIX, createAuthProvider, hashToken, type LocalIdentity } from "./auth";
import { syncCatalogFile, titleOptions } from "./bootstrap";
import { createGitLabConnect } from "./gitlab";
import { createGitLabSignIn, type GitLabSignIn } from "./gitlab-signin";
import { createOidcSignIn, type OidcSignIn } from "./oidc-signin";
import { runnerLogsUrl } from "./runner-logs";
import type { RunnerApiOptions } from "./runner-api";
import { createGoogleRunnerAuth, createSecretRunnerAuth } from "./runner-auth";
import { createSecretBox } from "./secrets";
import { createReviews } from "./reviews";
import { taskRequests } from "./requests";
import { createSuggestions } from "./suggestions";
import { createWebApp } from "./web";

loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL, poolOptions(env));
const store = new PgStore(pool);

/** Who the local user is: configured, or whoever commits on this machine. */
async function localIdentity(): Promise<LocalIdentity> {
  const git = env.AF_LOCAL_USER_EMAIL && env.AF_LOCAL_USER_NAME ? {} : await readGitIdentity();
  const login = userInfo().username;
  return {
    email: env.AF_LOCAL_USER_EMAIL ?? git.email ?? `${login}@localhost`,
    displayName: env.AF_LOCAL_USER_NAME ?? git.name ?? login,
  };
}

const local = env.AF_AUTH_PROVIDER === "local" ? await localIdentity() : undefined;
if (local && !["127.0.0.1", "::1", "localhost"].includes(env.AF_API_HOST)) {
  throw new Error(
    `AF_AUTH_PROVIDER=local trusts every request, so the API must listen on this machine only; AF_API_HOST is ${env.AF_API_HOST}. Use 127.0.0.1, or AF_AUTH_PROVIDER=token.`,
  );
}

// The container list and its kill button exist where the sandboxes are containers
// this process can see: the container provider, with its CLI on this machine.
const containers =
  env.AF_SANDBOX_PROVIDER === "docker" &&
  spawnSync(env.AF_SANDBOX_RUNTIME, ["--version"], { stdio: "ignore" }).status === 0;

// Each person's own GitLab token instead of one for the factory. The key their
// tokens are sealed under may live in the database, so the schema comes first.
let gitlabSignIn: GitLabSignIn | undefined;
let conversationToken: ((userId: string) => Promise<string | null>) | undefined;
let secretKeySource: "configured" | "database" | undefined;
if (env.AF_GITLAB_SIGNIN) {
  if (local) throw new Error("AF_GITLAB_SIGNIN is for AF_AUTH_PROVIDER=token, not local.");
  if (env.AF_AUTO_MIGRATE) await migrate(pool);
  const secret = await resolveSecretKey(pool, env.AF_SECRET_KEY);
  secretKeySource = secret.source;
  const secrets = createSecretBox(secret.key);
  conversationToken = (userId) => currentGitLabToken({ store, secrets, userId });
  gitlabSignIn = createGitLabSignIn({
    url: env.AF_SCM_GITLAB_URL,
    store,
    secrets,
    signup: { mode: env.AF_SIGNUP, allow: parseAllowList(env.AF_SIGNUP_ALLOW) },
    ...(env.AF_GITLAB_OAUTH_CLIENT_ID && { oauth: { clientId: env.AF_GITLAB_OAUTH_CLIENT_ID } }),
  });
}
// A company identity provider says who people are; the factory's own GitLab token
// does the rest, so everyone picks from what that token reaches.
let oidcSignIn: OidcSignIn | undefined;
if (env.AF_OIDC_ISSUER || env.AF_OIDC_CLIENT_ID) {
  if (!env.AF_OIDC_ISSUER || !env.AF_OIDC_CLIENT_ID) {
    throw new Error("AF_OIDC_ISSUER and AF_OIDC_CLIENT_ID go together: set both, or neither.");
  }
  if (local) throw new Error("AF_OIDC_ISSUER is for AF_AUTH_PROVIDER=token, not local.");
  oidcSignIn = createOidcSignIn({
    issuer: env.AF_OIDC_ISSUER,
    clientId: env.AF_OIDC_CLIENT_ID,
    allowedGroups: env.AF_OIDC_ALLOWED_GROUPS.split(",")
      .map((group) => group.trim())
      .filter(Boolean),
    signup: { mode: env.AF_SIGNUP, allow: parseAllowList(env.AF_SIGNUP_ALLOW) },
    store,
  });
}
if (env.AF_GITLAB_OAUTH_CLIENT_ID && !env.AF_GITLAB_SIGNIN) {
  throw new Error("AF_GITLAB_OAUTH_CLIENT_ID needs AF_GITLAB_SIGNIN=true.");
}

// Runners that cannot reach this database ask for everything here.
let runners: RunnerApiOptions | undefined;
if (env.AF_RUNNER_API) {
  const { AF_RUNNER_SERVICE_ACCOUNT: account } = env;
  runners = {
    ...(env.AF_CONVERSATION_EXECUTION && {
      executionLimits: {
        drafts: env.AF_CONVERSATION_EDITS,
        publication: env.AF_CONVERSATION_PUBLICATION && env.AF_CONVERSATION_EDITS,
        max: env.AF_RUNNER_MAX,
        perUser: env.AF_USER_MAX_ACTIVE_TASKS,
      },
    }),
    auth: env.AF_RUNNER_TOKEN
      ? createSecretRunnerAuth(env.AF_RUNNER_TOKEN)
      : createGoogleRunnerAuth({
          account: account ? () => Promise.resolve(account) : () => gcpServiceAccountEmail(),
        }),
    migrations: () => appliedMigrations(pool),
    ...(env.AF_GITLAB_SIGNIN && {
      gitlabToken: async (userId: string) => {
        const { key } = await resolveSecretKey(pool, env.AF_SECRET_KEY);
        return currentGitLabToken({
          store,
          secrets: createSecretBox(key),
          userId,
          oauth: env.AF_GITLAB_OAUTH_CLIENT_ID
            ? { url: env.AF_SCM_GITLAB_URL, clientId: env.AF_GITLAB_OAUTH_CLIENT_ID }
            : undefined,
          // A task can run for long, and is given its token once, at the start.
          minValidMs: 100 * 60_000,
          onRefreshError: (error) =>
            app.log.warn({ err: error }, "could not refresh a requester's GitLab token"),
        });
      },
    }),
  };
}

const factoryDirectory = env.GITLAB_TOKEN
  ? createGitLabDirectory({ url: env.AF_SCM_GITLAB_URL, token: env.GITLAB_TOKEN })
  : null;
const gitlab =
  env.AF_GITLAB_ENABLED && (local || oidcSignIn || gitlabSignIn)
    ? createGitLabConnect({
        url: env.AF_SCM_GITLAB_URL,
        directory: gitlabSignIn
          ? (userId) => gitlabSignIn.directoryForUser(userId)
          : factoryDirectory,
        store,
        catalogPath: local ? env.AF_CONFIG_PATH : null,
        ...(gitlabSignIn && {
          missingToken: env.AF_GITLAB_OAUTH_CLIENT_ID
            ? "Your GitLab sign-in has ended. Sign out and sign in with GitLab again."
            : "Your GitLab token is no longer stored here. Sign out and sign in again with a GitLab access token that has the api scope.",
        }),
      })
    : undefined;

// Use the same credential as the worker. A shared token can only surface a
// person's own factory work or an MR authored by their configured GitLab login.
const suggestions =
  env.AF_SCM_GITLAB_MODE === "read-write" && (factoryDirectory || gitlabSignIn)
    ? createSuggestions({
        ...(env.AF_DEFAULT_MODEL && { defaultModel: env.AF_DEFAULT_MODEL }),
        store,
        shared: !local && !!factoryDirectory,
        directoryFor: async (userId) =>
          factoryDirectory ?? gitlabSignIn?.directoryForUser(userId) ?? null,
        ...(gitlab && { connect: gitlab }),
      })
    : undefined;

const reviews =
  env.AF_GITLAB_ENABLED &&
  env.AF_GITLAB_REVIEWS &&
  env.AF_CONVERSATIONS_ENABLED &&
  conversationToken
    ? createReviews(store, env.AF_SCM_GITLAB_URL, conversationToken, undefined, {
        fixes:
          env.AF_GITLAB_REVIEW_FIXES && env.AF_CONVERSATION_EXECUTION && env.AF_CONVERSATION_EDITS,
        ci: env.AF_GITLAB_CI,
        traces: env.AF_GITLAB_CI_TRACES,
        discussionActions: env.AF_GITLAB_DISCUSSIONS && env.AF_SCM_GITLAB_MODE !== "read-only",
      })
    : undefined;
const models = createModelRegistry(env);
const app = await buildApp({
  conversationsEnabled: env.AF_CONVERSATIONS_ENABLED,
  sideChats: createSideChats(store, models, env, titleOptions(env, store, models).titleModel),
  executionEnabled: env.AF_CONVERSATION_EXECUTION,
  editingEnabled:
    env.AF_CONVERSATIONS_ENABLED && env.AF_CONVERSATION_EXECUTION && env.AF_CONVERSATION_EDITS,
  privateRepositories: conversationRepositories(store, env, conversationToken),
  requests: taskRequests(store, env, conversationToken),
  storeDraft: store.taskDraft.bind(store),
  citedDraft: store.citedDraft.bind(store),
  submitPublication: store.submitPublication.bind(store),
  publicationProviders: env.AF_CONVERSATION_PUBLICATION
    ? [
        ...(env.AF_SCM_GIT_MODE === "read-write"
          ? [
              "git",
              ...(env.AF_PROFILE === "local" &&
              env.AF_AUTH_PROVIDER === "local" &&
              env.AF_GITHUB_ENABLED
                ? ["github"]
                : []),
            ]
          : []),
        ...(env.AF_GITLAB_ENABLED &&
        env.AF_SCM_GITLAB_MODE === "read-write" &&
        !env.AF_SCM_GITLAB_GIT_URL_TEMPLATE
          ? ["gitlab"]
          : []),
      ]
    : [],
  ...(env.AF_DEFAULT_MODEL && {
    taskModels: {
      available: env.AF_AVAILABLE_MODELS,
      default: env.AF_DEFAULT_MODEL,
      effort: env.AF_MODEL_EFFORT,
    },
  }),
  ticketPattern: env.AF_TICKET_PATTERN || undefined,
  ...titleOptions(env, store, models),
  gitlabUrl: env.AF_SCM_GITLAB_URL,
  store,
  auth: createAuthProvider(env.AF_AUTH_PROVIDER, store, local),
  maxActiveTasks: env.AF_USER_MAX_ACTIVE_TASKS,
  ...(containers && {
    // Only the list and kill routes use this; the worker is what creates sandboxes.
    sandboxes: {
      provider: createDockerSandboxProvider({
        runtime: env.AF_SANDBOX_RUNTIME,
        image: env.AF_SANDBOX_IMAGE,
      }),
      runtime: env.AF_SANDBOX_RUNTIME,
    },
  }),
  gitlabEnabled: env.AF_GITLAB_ENABLED,
  ...(env.AF_GITHUB_ENABLED && { github: createGitHubConnect(store) }),
  ...(gitlab && { gitlab }),
  ...(gitlabSignIn && { gitlabSignIn }),
  ...(oidcSignIn && { oidcSignIn }),
  ...(suggestions && { suggestions }),
  ...(reviews && { reviews }),
  ...(env.AF_WEB_DIR && {
    web: createWebApp(resolve(projectRoot(), env.AF_WEB_DIR), env.AF_WEB_BASE_PATH),
  }),
  ...(runners && { runners }),
  ...(env.AF_JIRA_DEMO && {
    jiraDemo: new PgJiraDemo(pool),
    ...(gitlabSignIn &&
      jiraPersonalGitLab(env) && {
        jiraPersonalGitLab: async (user: string) => !!(await gitlabSignIn.directoryForUser(user)),
      }),
  }),
  ...(env.AF_WORKER_MODE === "dispatch" && {
    dispatch: {
      max: env.AF_RUNNER_MAX,
      startGraceMs: env.AF_RUNNER_START_SECONDS * 1000,
      usage: createMachineMonitor({ minMs: 3000 }),
      logsUrl: runnerLogsUrl(env),
    },
  }),
  logLevel: env.LOG_LEVEL,
});
// Not waited for, and no reason to stop: it is tried again with the first runner.
runners?.auth.prepare().then(
  (accepts) => app.log.info({ accepts }, "runner API ready"),
  (error: unknown) =>
    app.log.error(
      `The runner API cannot check runners yet: ${error instanceof Error ? error.message : String(error)}`,
    ),
);

const syncCatalog = async (): Promise<void> => {
  const synced = await syncCatalogFile(pool, env);
  if (synced) app.log.info(synced, "catalog synced");
  else
    app.log.warn(
      `No catalog file at ${env.AF_CONFIG_PATH}; using the catalog already in the database.`,
    );
};

let watcher: ReturnType<typeof watch> | undefined;
if (env.AF_AUTO_MIGRATE) {
  const applied = await migrate(pool);
  if (applied.length > 0) app.log.info({ applied }, "applied migrations");
  await syncCatalog();

  // On one machine, adding a repository is an edit to the catalog file: pick it up
  // without a restart. A deployment reads the catalog at start, as it always has.
  const path = local ? resolveConfigPath(env.AF_CONFIG_PATH) : null;
  try {
    if (path) {
      let pending: NodeJS.Timeout | undefined;
      watcher = watch(path, () => {
        clearTimeout(pending);
        // Editors save in several steps; wait for the file to settle.
        pending = setTimeout(() => {
          syncCatalog().catch((error: unknown) =>
            app.log.error(
              `The catalog file was not loaded: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
        }, 300);
      });
      watcher.on("error", () => undefined);
    }
  } catch {
    // Not every file system can be watched; the catalog is then read at start only.
  }
}

// Where nobody can run `admin token create` (a managed service with no shell), the
// first token comes from the platform's secret store: `email:af_...`. The person is
// made an admin if the catalog does not know them; the token is registered once.
if (env.AF_BOOTSTRAP_TOKEN) {
  const separator = env.AF_BOOTSTRAP_TOKEN.indexOf(":");
  const email = env.AF_BOOTSTRAP_TOKEN.slice(0, separator).trim();
  const token = env.AF_BOOTSTRAP_TOKEN.slice(separator + 1).trim();
  if (
    separator < 1 ||
    !email.includes("@") ||
    !token.startsWith(TOKEN_PREFIX) ||
    token.length < 24
  ) {
    throw new Error(
      `AF_BOOTSTRAP_TOKEN must be <email>:<token>, the token starting with "${TOKEN_PREFIX}" and at least 24 characters long.`,
    );
  }
  if (!(await store.findUserByTokenHash(hashToken(token)))) {
    const user =
      (await store.findUserByEmail(email)) ??
      (await store.upsertUser({
        email,
        displayName: email.split("@")[0] ?? email,
        isAdmin: true,
        scmLogins: {},
      }));
    await store.createApiToken({ userId: user.id, name: "bootstrap", tokenHash: hashToken(token) });
    app.log.info({ user: user.email }, "registered the bootstrap token");
  }
}
if (secretKeySource === "database") {
  app.log.warn(
    "AF_SECRET_KEY is not set: people's GitLab tokens are encrypted under a key kept in this database, so they are only as private as the database is.",
  );
}
if (local) app.log.info({ user: local.email }, "local auth: every request is this user");

// PostgreSQL schedules each opted-in user and coordinates API replicas.
let timer: NodeJS.Timeout | undefined;
let scanning: Promise<void> | undefined;
function pollSuggestions() {
  if (!suggestions || stopping || scanning) return;
  const warn = () => app.log.warn("Could not check automatic merge request tasks");
  scanning = suggestions
    .checkDue(env.AF_USER_MAX_ACTIVE_TASKS, warn, local?.email)
    .catch(warn)
    .finally(() => {
      scanning = undefined;
    });
}
const stopConversations = env.AF_CONVERSATIONS_ENABLED
  ? await startConversations(
      store,
      models,
      env,
      () => app.log.warn("Conversation processing failed"),
      conversationRepositories(store, env, conversationToken),
      reviews,
    )
  : undefined;
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  watcher?.close();
  await Promise.all([app.close(), stopConversations?.()]);
  await scanning;
  await store.close();
  await pool.end();
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.listen({ host: env.AF_API_HOST, port: env.AF_API_PORT });
if (suggestions) {
  timer = setInterval(pollSuggestions, 10_000);
  pollSuggestions();
}

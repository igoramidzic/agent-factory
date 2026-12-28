import { createGitHubConnect } from "./github";
import { spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { hostname, userInfo } from "node:os";
import { resolve } from "node:path";
import {
  boxNetworkTargets,
  createSandboxProvider,
  discoverLocalImages,
  runHere,
  sandboxNetworkNotice,
} from "@af/adapters";
import {
  ChatWorkspaces,
  chatCapabilities,
  jiraPersonalGitLab,
  loadDotEnv,
  loadEnv,
  projectRoot,
  resolveConfigPath,
  usesPersonalGitLab,
} from "@af/core";
import { PgStore, createPool, migrate, poolOptions, resolveSecretKey } from "@af/db";
import { createModelRegistry } from "@af/models";
import { readGitIdentity } from "@af/scm-git";
import { createGitLabDirectory } from "@af/scm-gitlab";
import { startTracing } from "@af/tracing";
import { parseAllowList } from "./allow-list";
import { createSideChats } from "./side-chats";
import { abandonedChatOwner, startChatWork } from "./chat-work";
import { startConversations } from "./conversations";
import { conversationRepositories } from "./repositories";
import { createAdminApp } from "./admin-app";
import { createAnalyst } from "./analyst";
import { configureJira } from "./plugins";
import { conversationCodebaseIndex, prepareCodebaseIndex } from "./codebase-index";
import { conversationDiscovery } from "./discovery";
import { buildApp } from "./app";
import { TOKEN_PREFIX, createAuthProvider, hashToken, type LocalIdentity } from "./auth";
import { syncCatalogFile, titleOptions, transcriptionOptions } from "./bootstrap";
import { createGitLabConnect } from "./gitlab";
import { createGitLabAccounts, type GitLabAccounts } from "./gitlab-accounts";
import { createOidcSignIn, type OidcSignIn } from "./oidc-signin";
import { createSecretBox } from "./secrets";
import { createReviews } from "./reviews";
import { chatGitLab } from "./gitlab-requests";
import { requestHosts } from "./request-hosts";
import { taskRequests } from "./requests";
import { startSuggestionWatcher, type SuggestionWatcher } from "./suggestions";
import { createWebApp } from "./web";
import { createWebFetch, webProxied } from "./web-fetch";

loadDotEnv();
const env = loadEnv();
// Before anything asks for a model.
const tracing = startTracing(env, "chats", (level, fields, message) =>
  app.log[level](fields, message),
);
const pool = createPool(env.DATABASE_URL, poolOptions(env));
const store = new PgStore(pool);
const analyst = createAnalyst(env, store);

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

// What chats can do here follows from the deployment's own settings.
const chat = chatCapabilities(env);
// Behind a proxy page requests are refused unless allowed, so the tool is not offered at all.
const web = chat.web && (env.AF_CHAT_WEB_PROXY || !webProxied());
if (
  chat.shell &&
  env.AF_SANDBOX_PROVIDER === "docker" &&
  spawnSync(env.AF_SANDBOX_RUNTIME, ["--version"], { stdio: "ignore" }).status !== 0
) {
  throw new Error(
    `Chats run commands in containers, and "${env.AF_SANDBOX_RUNTIME}" is not available here. Install it, or set AF_CHAT_SHELL=false for chats that read, edit and publish without a shell.`,
  );
}
discoverLocalImages(env);
const sandboxes = chat.shell ? createSandboxProvider(env) : undefined;

// Personal OAuth grants share the factory's secret box. The fallback key lives
// in the database, so the schema comes first.
let gitlabAccounts: GitLabAccounts | undefined;
let conversationToken: ((userId: string) => Promise<string | null>) | undefined;
if (env.AF_GITLAB_SIGNIN && local)
  throw new Error("AF_GITLAB_SIGNIN is for AF_AUTH_PROVIDER=token, not local.");
const needsSecrets =
  usesPersonalGitLab(env) || (env.AF_JIRA_PLUGIN_MODE === "cloud" && env.AF_JIRA_CLIENT_ID);
if (needsSecrets && env.AF_AUTO_MIGRATE) await migrate(pool);
const secret = needsSecrets ? await resolveSecretKey(pool, env.AF_SECRET_KEY) : undefined;
const secrets = secret && createSecretBox(secret.key);
const { board: jiraDemo, plugin: jira } = configureJira(env, pool, secrets);
if (usesPersonalGitLab(env) && secrets) {
  gitlabAccounts = createGitLabAccounts({
    url: env.AF_SCM_GITLAB_URL,
    groups: env.AF_SCM_GITLAB_GROUPS,
    store,
    secrets,
    ...(env.AF_GITLAB_SIGNIN && {
      signup: { mode: env.AF_SIGNUP, allow: parseAllowList(env.AF_SIGNUP_ALLOW) },
    }),
    ...(env.AF_GITLAB_OAUTH_CLIENT_ID && { oauth: { clientId: env.AF_GITLAB_OAUTH_CLIENT_ID } }),
    onRefreshError: (error) =>
      app.log.warn(
        `GitLab did not renew a person's token: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });
  // Chats renew the token as the repository picker does: GitLab's last two hours.
  conversationToken = gitlabAccounts.tokenForUser;
}
const gitlabSignIn = env.AF_GITLAB_SIGNIN ? gitlabAccounts : undefined;
const gitlabPlugin = gitlabSignIn ? undefined : gitlabAccounts;
// A company identity provider says who people are. GitLab is then a plugin that each
// person connects, or the factory's own token, from whose projects everyone picks.
let oidcSignIn: OidcSignIn | undefined;
if (env.AF_OIDC_ISSUER && env.AF_OIDC_CLIENT_ID) {
  if (local) throw new Error("AF_OIDC_ISSUER is for AF_AUTH_PROVIDER=token, not local.");
  oidcSignIn = createOidcSignIn({
    issuer: env.AF_OIDC_ISSUER,
    clientId: env.AF_OIDC_CLIENT_ID,
    ...(env.AF_OIDC_REDIRECT_URI && { redirectUri: env.AF_OIDC_REDIRECT_URI }),
    allowedGroups: env.AF_OIDC_ALLOWED_GROUPS.split(",")
      .map((group) => group.trim())
      .filter(Boolean),
    signup: { mode: env.AF_SIGNUP, allow: parseAllowList(env.AF_SIGNUP_ALLOW) },
    store,
  });
}

const factoryDirectory = env.GITLAB_TOKEN
  ? createGitLabDirectory({
      url: env.AF_SCM_GITLAB_URL,
      token: env.GITLAB_TOKEN,
      groups: env.AF_SCM_GITLAB_GROUPS,
    })
  : null;
const missingToken = !gitlabSignIn
  ? "GitLab is not connected. Connect it in Settings → Plugins."
  : env.AF_GITLAB_OAUTH_CLIENT_ID
    ? "Your GitLab sign-in has ended. Sign out and sign in with GitLab again."
    : "Your GitLab token is no longer stored here. Sign out and sign in again with a GitLab access token that has the api scope.";
const gitlab =
  env.AF_GITLAB_ENABLED && (local || oidcSignIn || gitlabAccounts)
    ? createGitLabConnect({
        url: env.AF_SCM_GITLAB_URL,
        directory: gitlabAccounts
          ? (userId) => gitlabAccounts.directoryForUser(userId)
          : factoryDirectory,
        store,
        catalogPath: local ? env.AF_CONFIG_PATH : null,
        ...(gitlabAccounts && { missingToken, plugin: !gitlabSignIn }),
      })
    : undefined;

const reviews =
  env.AF_GITLAB_ENABLED && env.AF_GITLAB_REVIEWS && conversationToken
    ? createReviews(store, env.AF_SCM_GITLAB_URL, conversationToken, undefined, {
        fixes: chat.publishes.includes("gitlab"),
        ci: true,
        traces: true,
        discussionActions: env.AF_SCM_GITLAB_MODE === "read-write",
      })
    : undefined;
const models = createModelRegistry(env);
const repositories = conversationRepositories(store, env, conversationToken);
const github = env.AF_GITHUB_ENABLED ? createGitHubConnect(store) : undefined;
const discovery = conversationDiscovery(store, env, repositories, conversationToken, {
  github,
  gitlab,
});
const codebaseIndex = conversationCodebaseIndex(env, (problem) =>
  app.log.warn(`Chats go without the codebase index: ${problem}`),
);
const admin = createAdminApp(env, projectRoot(), { gitlabToken: conversationToken });
const hosts = requestHosts(store, env, conversationToken);
// Suggestions lead to commits and replies, which need a host this deployment can write to.
const suggests = env.AF_SUGGESTIONS_MINUTES > 0 && chat.publishes.some((host) => host !== "git");
// Starts below, once the schema is there. The routes only need to be able to wake it.
let suggestions: SuggestionWatcher | undefined;
const app = await buildApp({
  requestHosts: hosts,
  ...(suggests && { suggestions: { wake: () => suggestions?.wake() } }),
  sideChats: createSideChats(store, models, env, titleOptions(env, store, models).titleModel),
  memoryModel: () => models.languageModel(env.AF_AUTHOR_MODEL),
  chat,
  privateRepositories: repositories,
  discovery,
  requests: taskRequests(store, env, conversationToken),
  storeDraft: store.taskDraft.bind(store),
  citedDraft: store.citedDraft.bind(store),
  submitPublication: store.submitPublication.bind(store),
  ...(env.AF_DEFAULT_MODEL && {
    taskModels: {
      available: env.AF_AVAILABLE_MODELS,
      default: env.AF_DEFAULT_MODEL,
      effort: env.AF_MODEL_EFFORT,
    },
  }),
  ticketPattern: env.AF_TICKET_PATTERN || undefined,
  ...titleOptions(env, store, models),
  ...transcriptionOptions(env, models),
  gitlabUrl: env.AF_SCM_GITLAB_URL,
  store,
  auth: createAuthProvider(env.AF_AUTH_PROVIDER, store, local),
  maxActiveTasks: env.AF_USER_MAX_ACTIVE_TASKS,
  ...(env.AF_CHAT_SUBAGENTS > 0 && { subagents: env.AF_CHAT_SUBAGENTS }),
  gitlabEnabled: env.AF_GITLAB_ENABLED,
  ...(env.AF_FULLSTORY_ORG_ID && { fullstoryOrgId: env.AF_FULLSTORY_ORG_ID }),
  ...(github && { github }),
  ...(gitlab && { gitlab }),
  ...(gitlabSignIn && { gitlabSignIn }),
  ...(oidcSignIn && { oidcSignIn }),
  ...(analyst && { analyst }),
  plugins: { jira, gitlab: gitlabPlugin },
  ...(reviews && { reviews }),
  ...(env.AF_WEB_DIR && {
    web: createWebApp(resolve(projectRoot(), env.AF_WEB_DIR), env.AF_WEB_BASE_PATH),
  }),
  ...(admin && { admin }),
  ...(jiraDemo && {
    jiraDemo,
    ...(gitlabAccounts &&
      jiraPersonalGitLab(env) && {
        jiraPersonalGitLab: async (user: string) => !!(await gitlabAccounts.directoryForUser(user)),
      }),
  }),
  logLevel: env.LOG_LEVEL,
});
tracing.check();
if (gitlabPlugin && !env.AF_GITLAB_OAUTH_CLIENT_ID)
  app.log.warn("Nobody can connect GitLab: AF_GITLAB_OAUTH_CLIENT_ID is not set.");
const syncCatalog = async (): Promise<void> => {
  const synced = await syncCatalogFile(pool, env);
  if (synced) app.log.info(synced, "catalog synced");
  else
    app.log.warn(
      `No catalog file at ${env.AF_CONFIG_PATH}; using the catalog already in the database.`,
    );
};

await prepareCodebaseIndex(env, pool, (problem) =>
  app.log.warn(`The schema of the codebase index was not prepared for its job: ${problem}`),
);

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
if (secret?.source === "database") {
  app.log.warn(
    "AF_SECRET_KEY is not set: personal tokens are encrypted under a key kept in this database, so they are only as private as the database is.",
  );
}
if (local) app.log.info({ user: local.email }, "local auth: every request is this user");

const stopConversations = await startConversations(
  store,
  models,
  env,
  (failure) => app.log.warn(failure ?? {}, "Conversation processing failed"),
  {
    repositories,
    discovery,
    hosts,
    reviews,
    gitlab: chatGitLab(store, env, conversationToken, gitlabPlugin?.confirmedToken),
    jira,
    codebaseIndex: codebaseIndex?.open,
    analyst: analyst?.forTask,
    web: web ? createWebFetch({ allowProxy: env.AF_CHAT_WEB_PROXY }) : undefined,
  },
);
if (suggests)
  suggestions = startSuggestionWatcher({
    store,
    hosts,
    model: () => models.languageModel(env.AF_SUGGESTION_MODEL ?? env.AF_AUTHOR_MODEL),
    ...(env.AF_MODEL_EFFORT && { effort: env.AF_MODEL_EFFORT }),
    minutes: env.AF_SUGGESTIONS_MINUTES,
    warn: (failure) => app.log.warn(failure, "Looking at open requests failed"),
  });

// Commands, edits and publication that chats queue are done here, in the service.
const workspaces =
  chat.shell && sandboxes
    ? new ChatWorkspaces({
        sandboxes,
        image: env.AF_SANDBOX_IMAGE,
        setupTimeoutMs: env.AF_VERIFY_TIMEOUT_SECONDS * 1000,
        idleMs: env.AF_CHAT_WORKSPACE_IDLE_MINUTES * 60_000,
        max: env.AF_CHAT_WORKSPACES,
        owner: `${hostname()}-${process.pid}`,
        abandoned: abandonedChatOwner,
        warn: (message) => app.log.warn(message),
        log: (level, fields, message) => app.log[level](fields, message),
        network: { targets: boxNetworkTargets(env), service: runHere },
      })
    : undefined;
const boxNetwork = workspaces && sandboxNetworkNotice(env);
if (boxNetwork) app.log.warn(boxNetwork);
if (chat.web && !web) {
  app.log.info(
    "Web pages are not offered to chats: this service sends requests through a proxy. AF_CHAT_WEB_PROXY=true allows them through it.",
  );
}
if (web && webProxied()) app.log.info("Chats read public web pages through this service's proxy.");
if (chat.unisolated) {
  app.log.warn(
    "AF_CHAT_SHELL=true with AF_SANDBOX_PROVIDER=process: chat commands share this service's files, network and credentials. For development only.",
  );
}
const sweepWorkspaces = (startup: boolean) =>
  workspaces
    ?.sweep(startup)
    .then((removed) => {
      if (removed > 0) app.log.info({ removed }, "removed leftover chat workspaces");
    })
    .catch((error: unknown) =>
      app.log.warn(
        `Could not look for leftover chat workspaces: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
const sweep = (startup: boolean) =>
  Promise.all([
    sweepWorkspaces(startup),
    store.sweepChatUploads().catch(() => app.log.warn("Could not clear expired chat uploads")),
  ]);
await sweep(true);
const sweeper = setInterval(() => void sweep(false), 5 * 60_000);
sweeper.unref();
const chatWork = await startChatWork({
  env,
  store,
  ...(workspaces && { workspaces }),
  ...(conversationToken && { personalToken: conversationToken }),
  warn: (message) => app.log.warn(message),
});
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  watcher?.close();
  clearInterval(sweeper);
  await Promise.all([app.close(), stopConversations(), chatWork.stop(), suggestions?.stop()]);
  await Promise.all([store.close(), tracing.stop()]);
  await Promise.all([pool.end(), codebaseIndex?.close(), admin?.close()]);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.listen({ host: env.AF_API_HOST, port: env.AF_API_PORT });

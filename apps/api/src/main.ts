import { loadDotEnv, loadEnv } from "@af/core";
import { PgStore, createPool, migrate } from "@af/db";
import { createGitHubAccountProvider } from "@af/scm-github";
import { createAccounts, parseAllowList, type Accounts } from "./accounts";
import { buildApp } from "./app";
import { createAuthProvider } from "./auth";
import { syncCatalogFile } from "./bootstrap";
import { createSecretBox } from "./secrets";

loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL);
const store = new PgStore(pool);

// Self-service sign-in is on when a GitHub App's client id is configured.
let accounts: Accounts | undefined;
if (env.GITHUB_APP_CLIENT_ID) {
  if (!env.GITHUB_APP_SLUG || !env.AF_SECRET_KEY) {
    throw new Error("GITHUB_APP_CLIENT_ID also needs GITHUB_APP_SLUG and AF_SECRET_KEY.");
  }
  if (env.AF_SCM_GITHUB_AUTH !== "app") {
    throw new Error(
      "Sign-in with GitHub needs AF_SCM_GITHUB_AUTH=app: people connect repositories by installing the GitHub App, so the worker has to act as that App.",
    );
  }
  accounts = createAccounts({
    store,
    providers: [
      createGitHubAccountProvider({
        clientId: env.GITHUB_APP_CLIENT_ID,
        clientSecret: env.GITHUB_APP_CLIENT_SECRET,
        appSlug: env.GITHUB_APP_SLUG,
        apiUrl: env.GITHUB_API_URL,
      }),
    ],
    secrets: createSecretBox(env.AF_SECRET_KEY),
    signup: { mode: env.AF_SIGNUP, allow: parseAllowList(env.AF_SIGNUP_ALLOW) },
    log: (message, detail) => app.log.warn(detail, message),
  });
}

const app = await buildApp({
  store,
  auth: createAuthProvider(env.AF_AUTH_PROVIDER, store),
  ...(accounts && { accounts }),
  maxActiveTasks: env.AF_USER_MAX_ACTIVE_TASKS,
  logLevel: env.LOG_LEVEL,
});

if (env.AF_AUTO_MIGRATE) {
  const applied = await migrate(pool);
  if (applied.length > 0) app.log.info({ applied }, "applied migrations");
  const synced = await syncCatalogFile(pool, env);
  if (synced) app.log.info(synced, "catalog synced");
  else
    app.log.warn(
      `No catalog file at ${env.AF_CONFIG_PATH}; using the catalog already in the database.`,
    );
}

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await app.close();
  await store.close();
  await pool.end();
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.listen({ host: env.AF_API_HOST, port: env.AF_API_PORT });

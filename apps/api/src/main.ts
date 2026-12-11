import { watch } from "node:fs";
import { userInfo } from "node:os";
import { loadDotEnv, loadEnv, resolveConfigPath } from "@af/core";
import { PgStore, createPool, migrate } from "@af/db";
import { createDockerSandboxProvider } from "@af/sandbox-docker";
import { readGitIdentity } from "@af/scm-git";
import { buildApp } from "./app";
import { createAuthProvider, type LocalIdentity } from "./auth";
import { syncCatalogFile } from "./bootstrap";

loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL);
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
const loopback = ["127.0.0.1", "::1", "localhost"].includes(env.AF_API_HOST);
if (local && !loopback) {
  throw new Error(
    `AF_AUTH_PROVIDER=local trusts every request, so the API must listen on this machine only; AF_API_HOST is ${env.AF_API_HOST}. Use 127.0.0.1, or AF_AUTH_PROVIDER=token.`,
  );
}

const app = await buildApp({
  store,
  auth: createAuthProvider(env.AF_AUTH_PROVIDER, store, local),
  maxActiveTasks: env.AF_USER_MAX_ACTIVE_TASKS,
  // Only the list and kill routes use this; the worker is what creates sandboxes.
  sandboxes: {
    provider: createDockerSandboxProvider({
      runtime: env.AF_SANDBOX_RUNTIME,
      image: env.AF_SANDBOX_IMAGE,
    }),
    runtime: env.AF_SANDBOX_RUNTIME,
  },
  logLevel: env.LOG_LEVEL,
});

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

  // Adding a repository is an edit to the catalog file: pick it up without a restart.
  const path = resolveConfigPath(env.AF_CONFIG_PATH);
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
}
if (local) app.log.info({ user: local.email }, "local auth: every request is this user");

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  watcher?.close();
  await app.close();
  await store.close();
  await pool.end();
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.listen({ host: env.AF_API_HOST, port: env.AF_API_PORT });

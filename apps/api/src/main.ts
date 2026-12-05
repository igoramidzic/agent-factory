import { loadDotEnv, loadEnv } from "@af/core";
import { PgStore, createPool, migrate } from "@af/db";
import { buildApp } from "./app";
import { createAuthProvider } from "./auth";
import { syncCatalogFile } from "./bootstrap";

loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL);
const store = new PgStore(pool);
const app = await buildApp({
  store,
  auth: createAuthProvider(env.AF_AUTH_PROVIDER, store),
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

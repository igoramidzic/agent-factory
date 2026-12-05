import { loadFactoryConfig, resolveConfigPath, type Env } from "@af/core";
import { syncCatalog, type SyncResult } from "@af/db";
import type pg from "pg";

/** Make the database's catalog match the catalog file, if there is one. */
export async function syncCatalogFile(
  pool: pg.Pool,
  env: Pick<Env, "AF_CONFIG_PATH">,
): Promise<(SyncResult & { path: string }) | null> {
  const path = resolveConfigPath(env.AF_CONFIG_PATH);
  if (!path) return null;
  const config = loadFactoryConfig(path);
  const result = await syncCatalog(pool, config, { scmProvider: config.defaults.scmProvider });
  return { ...result, path };
}

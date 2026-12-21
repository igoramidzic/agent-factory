import {
  loadFactoryConfig,
  resolveConfigPath,
  type Env,
  type ModelRegistry,
  type TaskStore,
} from "@af/core";
import { syncCatalog, type SyncResult } from "@af/db";
import type pg from "pg";
import type { AppOptions } from "./app";

export function titleOptions(
  env: Pick<Env, "AF_TITLE_MODEL" | "AF_AUTHOR_MODEL">,
  store: Pick<TaskStore, "getTla">,
  models: ModelRegistry,
): Pick<AppOptions, "titleModel"> {
  if (env.AF_TITLE_MODEL === "off") return {};
  return {
    titleModel: async (tlaId, chatModel) =>
      models.languageModel(
        env.AF_TITLE_MODEL ??
          chatModel ??
          (tlaId ? (await store.getTla(tlaId))?.settings.authorModel : undefined) ??
          env.AF_AUTHOR_MODEL,
      ),
  };
}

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

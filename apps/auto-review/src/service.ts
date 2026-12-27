/** The whole service: its tables, the reviews, and an address that says it is up. */

import { fileURLToPath } from "node:url";
import type { LanguageModel } from "@af/core";
import { createPool, letRead, migrate, poolOptions } from "@af/db/connection";
import { createModelRegistry } from "@af/models";
import { fastify, LogController } from "fastify";
import { reviewAccess } from "./access";
import { startReviews } from "./reviews";
import type { Settings } from "./settings";
import { ReviewStore } from "./store";
import type { WorkLoop } from "./work-loop";

export const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
/** Its queries are short, and the server's limit counts for everything that uses the database. */
const CONNECTIONS = 5;

export interface Service {
  address: string;
  /** Hands back the reviews that are running, for another process or the next start. */
  stop(): Promise<void>;
}

export async function startService(
  settings: Settings,
  { model, tickMs }: { model?: LanguageModel; tickMs?: number } = {},
): Promise<Service> {
  const app = fastify({
    logger: { level: settings.LOG_LEVEL },
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.get("/health", () => ({ ok: true }));
  const pool = createPool(settings.DATABASE_URL, {
    ...poolOptions(settings),
    schema: settings.AF_AUTO_REVIEW_DB_SCHEMA,
    max: CONNECTIONS,
  });
  let reviews: WorkLoop | undefined;
  const stop = async () => {
    await Promise.all([app.close(), reviews?.stop()]);
    await pool.end();
  };

  try {
    const access = reviewAccess(settings);
    const { gitlab, github } = access.scopes;
    const applied = await migrate(pool, migrations);
    if (applied.length) app.log.info({ applied }, "Applied migrations");
    await letRead(pool, settings.AF_AUTO_REVIEW_READERS);
    if (gitlab.names.length + github.names.length) {
      reviews = await startReviews({
        store: new ReviewStore(pool),
        access,
        // Made now, so that a missing key ends the start and not every review.
        model:
          model ??
          createModelRegistry(settings).languageModel(
            settings.AF_AUTO_REVIEW_MODEL ?? settings.AF_AUTHOR_MODEL,
          ),
        effort: settings.AF_MODEL_EFFORT,
        atOnce: settings.AF_AUTO_REVIEW_MAX,
        log: (level, fields, message) => app.log[level](fields, message),
        ...(tickMs !== undefined && { tickMs }),
      });
      app.log.info({ gitlab, github }, "Reviewing requests");
    } else app.log.warn("AF_AUTO_REVIEW_GITLAB names no group or project, so nothing is reviewed");
    const address = await app.listen({
      host: settings.AF_AUTO_REVIEW_HOST,
      port: settings.PORT,
    });
    return { address, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

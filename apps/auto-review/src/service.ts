/** The whole service: its tables, the reviews, and an address that says it is up. */

import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { namesNothing, type LanguageModel } from "@af/core";
import {
  createPool,
  letChoose,
  letRead,
  migrate,
  openChoice,
  poolOptions,
} from "@af/db/connection";
import { createModelRegistry } from "@af/models";
import { fastify, LogController } from "fastify";
import { reviewAccess } from "./access";
import { CHOICE_MS, startReviews } from "./reviews";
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
  {
    model,
    choiceMs = CHOICE_MS,
    tickMs,
  }: { model?: LanguageModel; tickMs?: number; choiceMs?: number } = {},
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
  let waiting: Promise<void> | undefined;
  const stopped = new AbortController();
  const stop = async () => {
    stopped.abort();
    await Promise.all([app.close(), waiting]);
    await reviews?.stop();
    await pool.end();
  };

  try {
    const access = reviewAccess(settings);
    const applied = await migrate(pool, migrations);
    if (applied.length) app.log.info({ applied }, "Applied migrations");
    await letRead(pool, settings.AF_AUTO_REVIEW_READERS);
    await letChoose(pool, settings.AF_AUTO_REVIEW_READERS);
    const choice = () => openChoice(pool, access.scopes);
    const store = new ReviewStore(pool);
    const start = async () => {
      reviews = await startReviews({
        store,
        access,
        choice,
        // Made now, so that a missing key ends the start and not every review.
        model:
          model ??
          createModelRegistry(settings).languageModel(
            settings.AF_AUTO_REVIEW_MODEL ?? settings.AF_AUTHOR_MODEL,
          ),
        effort: settings.AF_MODEL_EFFORT,
        atOnce: settings.AF_AUTO_REVIEW_MAX,
        log: (level, fields, message) => app.log[level](fields, message),
        choiceMs,
        ...(tickMs !== undefined && { tickMs }),
      });
      app.log.info(await choice(), "Reviewing requests");
    };
    /** Without anything to review it needs no model. It starts once somebody chooses something. */
    const startLater = async () => {
      let said = "";
      while (!stopped.signal.aborted) {
        await sleep(choiceMs, undefined, { signal: stopped.signal }).catch(() => undefined);
        if (stopped.signal.aborted) return;
        try {
          if (!namesNothing(await choice())) return await start();
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (reason !== said) app.log.error({ reason }, "Could not start to review");
          said = reason;
        }
      }
    };
    if (namesNothing(await choice())) {
      app.log.warn(
        "No repository is chosen, so nothing is reviewed. Pick some in the admin app, or set AF_AUTO_REVIEW_GITLAB",
      );
      await store.open([]);
      waiting = startLater();
    } else await start();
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

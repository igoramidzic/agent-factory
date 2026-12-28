/** The whole service: its tables, the reviews, the experiments, and an address that says it is up. */

import { setTimeout as sleep } from "node:timers/promises";
import { namesNothing, type LanguageModel, type RepositoryChoice } from "@af/core";
import { openChoice } from "@af/db/connection";
import { createModelRegistry } from "@af/models";
import { reviewCases } from "@af/review-cases";
import { startTracing } from "@af/tracing";
import { fastify, LogController } from "fastify";
import { reviewAccess } from "./access";
import { openDatabase } from "./database";
import { startExperiments } from "./experiments/run";
import { TrialStore } from "./experiments/store";
import { CHOICE_MS, startReviews } from "./reviews";
import { reviewModel, type Settings } from "./settings";
import { ReviewStore } from "./store";
import type { WorkLoop } from "./work-loop";

/** How often it says that it is there. The admin app takes three times as long for gone. */
const TELL_MS = 60_000;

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
  const { pool, prepare } = openDatabase(settings);
  const tracing = startTracing(settings, "auto-review", (level, fields, message) =>
    app.log[level](fields, message),
  );
  tracing.check();
  let reviews: WorkLoop | undefined;
  let waiting: Promise<void> | undefined;
  let experiments: WorkLoop | undefined;
  let telling: NodeJS.Timeout | undefined;
  const stopped = new AbortController();
  const end = async () => {
    stopped.abort();
    clearInterval(telling);
    await Promise.all([app.close(), waiting]);
    await Promise.all([reviews?.stop(), experiments?.stop()]);
    await Promise.all([pool.end(), tracing.stop()]);
  };
  let ending: Promise<void> | undefined;
  /** Ctrl-C reaches it twice when something else runs it: from the terminal, and from that. */
  const stop = () => (ending ??= end());

  try {
    const access = reviewAccess(settings);
    const applied = await prepare();
    if (applied.length) app.log.info({ applied }, "Applied migrations");
    const models = createModelRegistry(settings);
    const choice = () => openChoice(pool, access.scopes);
    const store = new ReviewStore(pool);
    const start = async (chosen: RepositoryChoice) => {
      reviews = await startReviews({
        store,
        access,
        choice,
        // Made now, so that a missing key ends the start and not every review.
        model: model ?? models.languageModel(reviewModel(settings)),
        modelName: reviewModel(settings),
        effort: settings.AF_MODEL_EFFORT,
        atOnce: settings.AF_AUTO_REVIEW_MAX,
        log: (level, fields, message) => app.log[level](fields, message),
        choiceMs,
        ...(tickMs !== undefined && { tickMs }),
      });
      app.log.info(chosen, "Reviewing requests");
    };
    /** Without anything to review it needs no model. It starts once somebody chooses something. */
    const startLater = async () => {
      let said = "";
      while (!stopped.signal.aborted) {
        await sleep(choiceMs, undefined, { signal: stopped.signal }).catch(() => undefined);
        if (stopped.signal.aborted) return;
        try {
          const chosen = await choice();
          if (!namesNothing(chosen)) return await start(chosen);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (reason !== said) app.log.error({ reason }, "Could not start to review");
          said = reason;
        }
      }
    };
    const chosen = await choice();
    if (namesNothing(chosen)) {
      app.log.warn(
        "No repository is chosen, so nothing is reviewed. Pick some in the admin app, or set AF_AUTO_REVIEW_GITLAB",
      );
      await store.open([]);
      waiting = startLater();
    } else await start(chosen);
    const trials = new TrialStore(pool);
    const atOnce = settings.AF_AUTO_REVIEW_EXPERIMENTS;
    if (atOnce)
      experiments = startExperiments({
        store: trials,
        cases: reviewCases(),
        model: (name) => model ?? models.languageModel(name),
        atOnce,
        log: (level, fields, message) => app.log[level](fields, message),
        ...(tickMs !== undefined && { tickMs }),
      });
    const tell = () =>
      trials.tell({
        model: reviewModel(settings),
        effort: settings.AF_MODEL_EFFORT,
        experiments: atOnce,
      });
    await tell();
    // The next one makes up for one that fails.
    telling = setInterval(() => void tell().catch(() => undefined), TELL_MS);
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

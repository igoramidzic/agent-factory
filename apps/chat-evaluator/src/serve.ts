/** The evaluator as a service, beside the chats of a deployment: it stays, and takes whatever waits. */

import { setTimeout as sleep } from "node:timers/promises";
import { traceOf } from "@af/core";
import { startEvaluator, type EvaluatorInput } from "./run";
import { sweep } from "./world/service";

/** How often it says that it is there. The admin app takes three times as long for gone. */
const TELL_MS = 60_000;
/** What is started in the admin app begins within this time. */
const TICK_MS = 5000;

/** Ends once it is stopped. What it holds then goes back in line, for the next start. */
export async function serve(
  input: EvaluatorInput,
  stopped: AbortSignal,
  { tellMs = TELL_MS }: { tellMs?: number } = {},
): Promise<void> {
  const { store, db, atOnce, log } = input;
  const look = async () => {
    await store.isThere(atOnce);
    const schemas = await sweep(db);
    if (schemas) log("info", { schemas }, "Removed what killed test chats had left");
  };
  // Without the database there is nothing to do here. Whatever started it tries again.
  await look();
  const evaluator = await startEvaluator({ tickMs: TICK_MS, ...input });
  log("info", { atOnce }, "Waiting for evaluations of the chats");
  try {
    while (!stopped.aborted) {
      await sleep(tellMs, undefined, { signal: stopped }).catch(() => undefined);
      if (stopped.aborted) break;
      // The next time makes up for one that fails.
      await look().catch((error: unknown) =>
        log("warn", traceOf(error), "Could not say that the evaluator is there"),
      );
    }
  } finally {
    await evaluator.stop();
  }
}

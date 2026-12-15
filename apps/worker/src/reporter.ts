/**
 * A runner saying what it is doing and what that takes, every few seconds, for the
 * Containers page. A report that fails is dropped: watching never disturbs the work.
 */

import { errorMessage, type MachineUsage, type RunnerRegistry } from "@af/core";
import type { WorkerLogger } from "./worker";

export interface ReporterOptions {
  id: string;
  store: Pick<RunnerRegistry, "reportRunner">;
  usage: () => MachineUsage;
  /** The task in hand, if any. */
  task: () => string | null;
  log: WorkerLogger;
  everyMs?: number;
}

export function startReporter(options: ReporterOptions): { stop(): Promise<void> } {
  const startedAt = new Date();
  let sending: Promise<void> | null = null;
  let complained = false;
  const send = (ended: boolean): Promise<void> =>
    options.store
      .reportRunner({
        id: options.id,
        taskId: options.task(),
        startedAt,
        usage: options.usage(),
        ended,
      })
      .catch((error: unknown) => {
        if (!complained) {
          options.log.warn(
            { error: errorMessage(error) },
            "could not report what this runner does",
          );
        }
        complained = true;
      });
  const tick = () => {
    sending ??= send(false).finally(() => (sending = null));
  };
  tick();
  const timer = setInterval(tick, options.everyMs ?? 5000);
  return {
    async stop() {
      clearInterval(timer);
      // In order: a report still on its way must not follow the last one.
      await sending;
      await send(true);
    },
  };
}

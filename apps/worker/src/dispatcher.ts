/**
 * The dispatcher assigns a slot to each queued task. A warm runner can claim
 * only its own follow-up. New runners take the oldest unreserved work.
 */

import {
  errorMessage,
  managedWorkspaceRoute,
  supportsWorkspaceRoute,
  type RunnerRegistry,
  type TaskStore,
  type WorkspaceRoute,
} from "@af/core";
import type { WorkerLogger } from "./worker";

/**
 * Starts one runner. Resolves once it is on its way, with the name it will report
 * itself under; null when the platform did not say.
 */
export type RunnerLauncher = (route?: WorkspaceRoute) => Promise<string | null>;

export interface DispatcherOptions {
  store: Pick<
    TaskStore,
    | "queueSnapshot"
    | "grantWarmTask"
    | "reserveRunnerStart"
    | "finishRunnerStart"
    | "trimWarmRunners"
    | "recoverExpired"
    | "onTaskQueued"
    | "appendEvent"
  > &
    Partial<Pick<RunnerRegistry, "runnerStarted">>;
  launch: RunnerLauncher;
  /** Runners at once: tasks running, plus runners started that have not taken a task yet. */
  maxRunners: number;
  perUser?: number;
  maxWarm?: number;
  maxAttempts: number;
  /**
   * A task still queued this long after a runner was started for it gets another:
   * the first one never arrived, or took a different task and no more.
   */
  startGraceMs: number;
  log: WorkerLogger;
  pollMs?: number;
  recoverMs?: number;
  /** After a failed start, the task is left alone this long. */
  retryMs?: number;
}

// Cover the launch request itself (including the Cloud Run request's 30 s
// timeout). After a response the full arrival grace period starts afresh.
const LAUNCH_TIMEOUT_MS = 60_000;

export class Dispatcher {
  private timers: NodeJS.Timeout[] = [];
  private unsubscribe: (() => Promise<void>) | null = null;
  private stopping = false;
  private looking = false;
  private lookAgain = false;
  private idle: Promise<void> = Promise.resolve();
  /** The last fault told to people, so a standing one is one line per task, not one per look. */
  private readonly told = new Map<string, string>();

  constructor(private readonly options: DispatcherOptions) {}

  async start(): Promise<void> {
    const { store } = this.options;
    this.unsubscribe = await store.onTaskQueued(() => this.look());
    this.timers.push(
      setInterval(() => this.look(), this.options.pollMs ?? 5000),
      setInterval(() => void this.recover(), this.options.recoverMs ?? 30_000),
    );
    await this.recover();
    this.look();
  }

  /** Stops starting runners. The ones already started go on: their tasks are theirs. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.unsubscribe?.();
    this.unsubscribe = null;
    await this.idle;
  }

  /** A runner that died leaves its task running with a lease that runs out; nobody else is here to notice. */
  private async recover(): Promise<void> {
    try {
      const recovered = await this.options.store.recoverExpired(this.options.maxAttempts);
      if (recovered > 0) {
        this.options.log.warn({ recovered }, "recovered tasks whose runner stopped responding");
        this.look();
      }
    } catch (error) {
      this.options.log.error({ error: errorMessage(error) }, "lease recovery failed");
    }
  }

  /** Start a runner for every queued task that has none on its way. Safe to call at any time. */
  private look(): void {
    if (this.looking) {
      this.lookAgain = true;
      return;
    }
    this.looking = true;
    this.idle = (async () => {
      try {
        do {
          this.lookAgain = false;
          if (!this.stopping) await this.dispatch();
        } while (this.lookAgain && !this.stopping);
      } catch (error) {
        this.options.log.error({ error: errorMessage(error) }, "looking at the queue failed");
      } finally {
        this.looking = false;
      }
    })();
  }

  private async dispatch(): Promise<void> {
    const { store, log, maxRunners, startGraceMs } = this.options;
    // This pool launches managed jobs only. Apply the same constraint to
    // discovery and reservation, including after a lost or failed launch.
    const routes = [managedWorkspaceRoute];
    const { queued, running } = await store.queueSnapshot(200, routes);
    const waiting = new Set(queued.map((task) => task.id));
    for (const taskId of this.told.keys()) {
      if (!waiting.has(taskId)) this.told.delete(taskId);
    }

    // The snapshot avoids unnecessary writes. The store checks the task and
    // available slots again under lock, including starts by other dispatchers.
    let used = running + queued.filter((task) => task.granted || task.pending).length;
    for (const task of queued) {
      if (this.stopping) return;
      if (used >= maxRunners) break;
      if (task.granted || task.pending) continue;
      if (!supportsWorkspaceRoute(routes, task.workspaceRoute)) continue;
      if (task.warm) {
        if (await store.grantWarmTask(task.id, maxRunners)) used++;
        continue;
      }
      const token = await store.reserveRunnerStart(
        task.id,
        maxRunners,
        LAUNCH_TIMEOUT_MS + startGraceMs,
        this.options.perUser,
        routes,
      );
      if (!token) continue;
      used++;
      let runner: string | null;
      try {
        runner = await this.options.launch(
          task.execution ? (task.workspaceRoute ?? managedWorkspaceRoute) : undefined,
        );
      } catch (error) {
        const message = errorMessage(error);
        log.error({ taskId: task.id, error: message }, "could not start a runner");
        await store.finishRunnerStart(task.id, token, false, this.options.retryMs ?? 30_000);
        if (task.execution) continue;
        await this.tell(
          task.id,
          `Could not start a runner for this task; trying again shortly. ${message}`,
        );
        continue;
      }
      // A database error after launch must never be mistaken for a failed launch.
      await store.finishRunnerStart(task.id, token, true, startGraceMs);
      if (task.execution) continue;
      if (runner) {
        await store.runnerStarted?.(runner, task.id).catch((error: unknown) => {
          log.warn({ runner, error: errorMessage(error) }, "could not note a runner's start");
        });
      }
      log.info({ taskId: task.id, runner, again: !!task.retry }, "runner started");
      await store
        .appendEvent(task.id, "step.started", {
          step: "container",
          ...(runner ? { runner } : {}),
        })
        .catch(() => undefined);
      if (task.retry) {
        await this.tell(
          task.id,
          `A runner was started for this task but did not take it within ${Math.round(startGraceMs / 1000)} s; started another. If this goes on, the log of the runner says why: an image that does not match the service's, or another database.`,
        );
      } else {
        this.told.delete(task.id);
      }
    }
    // Never wait for an idle machine to exit before starting queued work.
    await store.trimWarmRunners(this.options.maxWarm ?? 2, maxRunners);
  }

  /** Writes a line on the task, unless it is the last one written there. */
  private async tell(taskId: string, message: string): Promise<void> {
    if (this.told.get(taskId) === message) return;
    this.told.set(taskId, message);
    await this.options.store.appendEvent(taskId, "task.log", { message }).catch(() => undefined);
  }
}

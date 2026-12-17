/**
 * The dispatcher: a worker that runs no task itself. For every task in the queue
 * it starts a runner, a `once` worker on a machine of its own, which claims work
 * from the same queue, does it and exits. So the machine a task needs is paid for
 * only while the task runs, and what stays on is small.
 *
 * Cloud SQL dispatchers reserve exactly one task per execution. Other workers
 * take the oldest available task.
 */

import { errorMessage, type RunnerRegistry, type TaskStore } from "@af/core";
import type { WorkerLogger } from "./worker";

/**
 * Starts one runner. Resolves once it is on its way, with the name it will report
 * itself under, null for an unnamed launch, false when already reserved.
 */
export type RunnerLauncher = (taskId: string) => Promise<string | null | false>;

export interface DispatcherOptions {
  store: Pick<TaskStore, "queueSnapshot" | "recoverExpired" | "onTaskQueued" | "appendEvent"> &
    Partial<Pick<RunnerRegistry, "runnerStarted">>;
  launch: RunnerLauncher;
  /** Runners at once: tasks running, plus runners started that have not taken a task yet. */
  maxRunners: number;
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

interface Launched {
  /** The task's `queuedAt` when its runner was started: queued again later, it differs. */
  queuedAt: number;
  /** When to stop waiting for that runner. */
  until: number;
  /** Whether a runner was started at all, or starting it failed. */
  started: boolean;
}

export class Dispatcher {
  private readonly launched = new Map<string, Launched>();
  private timers: NodeJS.Timeout[] = [];
  private unsubscribe: (() => Promise<void>) | null = null;
  private stopping = false;
  private looking = false;
  private lookAgain = false;
  private idle: Promise<void> = Promise.resolve();
  /** The last fault told to people, so a standing one is one line per task, not one per look. */
  private readonly told = new Map<string, string>();

  constructor(private readonly options: DispatcherOptions) {}

  /** Runners started and still awaited. */
  get pendingCount(): number {
    return this.launched.size;
  }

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
    const { queued, running } = await store.queueSnapshot(200);
    const now = Date.now();

    // Forget runners whose task was taken (by them or by another), or queued anew since.
    const waiting = new Map(queued.map((task) => [task.id, task.queuedAt.getTime()]));
    for (const [taskId, entry] of this.launched) {
      if (waiting.get(taskId) !== entry.queuedAt) this.launched.delete(taskId);
    }
    for (const taskId of this.told.keys()) {
      if (!waiting.has(taskId)) this.told.delete(taskId);
    }

    for (const task of queued) {
      if (this.stopping) return;
      const entry = this.launched.get(task.id);
      if (entry && now < entry.until) continue;
      // Runners still awaited count as running: each is about to take a task.
      const awaited = [...this.launched.values()].filter((other) => now < other.until).length;
      if (running + awaited >= maxRunners) return;

      const queuedAt = task.queuedAt.getTime();
      try {
        const runner = await this.options.launch(task.id);
        if (runner === false) {
          // Another revision reserved this task. Count its pending execution
          // without announcing a launch or delaying recovery a full grace period.
          this.launched.set(task.id, {
            queuedAt,
            until: Date.now() + (this.options.pollMs ?? 5000),
            started: false,
          });
          continue;
        }
        this.launched.set(task.id, { queuedAt, until: Date.now() + startGraceMs, started: true });
        if (runner) {
          await store.runnerStarted?.(runner, task.id).catch((error: unknown) => {
            log.warn({ runner, error: errorMessage(error) }, "could not note a runner's start");
          });
        }
        log.info({ taskId: task.id, runner, again: entry !== undefined }, "runner started");
        // The task is no longer waiting for room: its container is on its way.
        await store
          .appendEvent(task.id, "step.started", {
            step: "container",
            ...(runner ? { runner } : {}),
          })
          .catch(() => undefined);
        if (entry?.started) {
          await this.tell(
            task.id,
            `A runner was started for this task but did not take it within ${Math.round(startGraceMs / 1000)} s; started another. If this goes on, the log of the runner says why: an image that does not match the service's, or another database.`,
          );
        } else {
          this.told.delete(task.id);
        }
      } catch (error) {
        const message = errorMessage(error);
        this.launched.set(task.id, {
          queuedAt,
          until: Date.now() + (this.options.retryMs ?? 30_000),
          started: false,
        });
        log.error({ taskId: task.id, error: message }, "could not start a runner");
        await this.tell(
          task.id,
          `Could not start a runner for this task; trying again shortly. ${message}`,
        );
      }
    }
  }

  /** Writes a line on the task, unless it is the last one written there. */
  private async tell(taskId: string, message: string): Promise<void> {
    if (this.told.get(taskId) === message) return;
    this.told.set(taskId, message);
    await this.options.store.appendEvent(taskId, "task.log", { message }).catch(() => undefined);
  }
}

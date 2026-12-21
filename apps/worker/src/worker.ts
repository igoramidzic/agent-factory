/**
 * The work loop. PostgreSQL is the queue: a worker claims a task with a lease,
 * keeps the lease alive while the pipeline runs, and lets go when the pipeline
 * stops. A warm runner holds only a disposable workspace.
 * Every follow-up still requires a new lease.
 */

import {
  CANCEL_REASON,
  SHUTDOWN_REASON,
  errorMessage,
  type RunOutcome,
  type RunnerStore,
  type ExecutionClaim,
  type BoxLimits,
  type WorkClaim,
} from "@af/core";
import { checkWorkClaim } from "./workspaces";

export { SHUTDOWN_REASON };
export const LEASE_LOST_REASON = "lease_lost";

export interface WorkerLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

export interface WorkerOptions {
  store: RunnerStore;
  execution?: {
    limits: BoxLimits;
    publish?: (claim: NonNullable<WorkClaim["publication"]>, signal: AbortSignal) => Promise<void>;
    run: (claim: ExecutionClaim, signal: AbortSignal) => Promise<void>;
  };
  /** Runs the pipeline for one task until it finishes, waits on a human, or is aborted. */
  run(taskId: string, signal: AbortSignal): Promise<RunOutcome>;
  workerId: string;
  concurrency: number;
  leaseMs: number;
  maxAttempts: number;
  log: WorkerLogger;
  /** Fallback poll for new work; notifications make the common case immediate. */
  pollMs?: number;
  /** Single-task runners only. After a turn, only accept the same task. */
  idleMs?: number;
  workspaceReady?: () => boolean;
  runnerId?: string;
  heartbeatMs?: number;
  /** How often expired leases are recovered. */
  recoverMs?: number;
  /** Delay before the one extra look at the queue after it seemed empty. */
  settleMs?: number;
  /**
   * Called when the queue was empty on two looks in a row and nothing is running:
   * for a worker that is started to do the work there is and then leave.
   */
  onIdle?: () => void;
}

export class Worker {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private warm: { taskId: string; until: number } | null = null;
  private timers: NodeJS.Timeout[] = [];
  private unsubscribe: (() => Promise<void>) | null = null;
  private stopping = false;
  private pumping = false;
  private pumpAgain = false;
  /** The pump in progress, if any: a claim it has on its way may still bring a task. */
  private pumped: Promise<void> = Promise.resolve();
  private settle: NodeJS.Timeout | null = null;

  constructor(private readonly options: WorkerOptions) {}

  get activeCount(): number {
    return this.active.size;
  }

  /** Keep the reporter attached even when a short turn fell between samples. */
  get assignedTask(): string | null {
    return this.currentTask ?? this.warm?.taskId ?? null;
  }

  /** A task being worked on, if any. */
  get currentTask(): string | null {
    return this.active.keys().next().value ?? null;
  }

  async start(): Promise<void> {
    const { store, leaseMs } = this.options;
    this.unsubscribe = await store.onTaskQueued(() => this.pump());
    this.timers.push(
      setInterval(() => this.pump(), this.options.pollMs ?? 5000),
      setInterval(() => void this.recover(), this.options.recoverMs ?? Math.max(1000, leaseMs / 2)),
    );
    await this.recover();
    this.pump();
  }

  /** Stop claiming, interrupt running tasks and hand them back to the queue. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (this.settle) clearTimeout(this.settle);
    this.settle = null;
    await this.unsubscribe?.();
    this.unsubscribe = null;
    for (const { controller } of this.active.values()) controller.abort(SHUTDOWN_REASON);
    // A claim already sent can still bring a task; it is launched, and stopped with the rest.
    await this.pumped;
    for (const { controller } of this.active.values()) controller.abort(SHUTDOWN_REASON);
    await Promise.all([...this.active.values()].map((entry) => entry.done));
    if (this.warm) await this.pollWarm(0);
  }

  private async recover(): Promise<void> {
    try {
      const recovered = await this.options.store.recoverExpired(this.options.maxAttempts);
      if (recovered > 0) {
        this.options.log.warn({ recovered }, "recovered tasks whose worker stopped responding");
        this.pump();
      }
    } catch (error) {
      this.options.log.error({ error: errorMessage(error) }, "lease recovery failed");
    }
  }

  private async pollWarm(remainingMs: number): Promise<void> {
    const { store, workerId, leaseMs, log } = this.options;
    const taskId = this.warm!.taskId;
    let result;
    try {
      result = await store.pollWarmTask(
        taskId,
        workerId,
        leaseMs,
        remainingMs,
        this.options.workspaceReady?.(),
        this.options.runnerId ?? workerId,
      );
    } catch (error) {
      log.warn({ taskId, error: errorMessage(error) }, "warm reservation lost");
    }
    if (result === "idle") return;
    this.warm = null;
    if (result === "claimed") this.launch(taskId);
    else if (!this.stopping) this.options.onIdle?.();
  }

  /** Claim tasks until at capacity or the queue is empty. Safe to call at any time. */
  private pump(settling = false): void {
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    this.pumped = (async () => {
      let sawEmpty = false;
      try {
        do {
          this.pumpAgain = false;
          if (this.warm && !this.stopping) {
            // A retained checkout follows the database deadline, which the
            // requester may have extended. Reserve zero for explicit shutdown.
            const floor = this.options.workspaceReady?.() ? 1 : 0;
            await this.pollWarm(Math.max(floor, this.warm.until - Date.now()));
            return;
          }
          while (!this.stopping && this.active.size < this.options.concurrency) {
            const { execution, store, workerId, leaseMs } = this.options;
            const task: WorkClaim | null =
              execution && store.claimWork
                ? await store.claimWork(workerId, leaseMs, execution.limits)
                : await store.claimNextTask(
                    this.options.workerId,
                    this.options.leaseMs,
                    Boolean(this.options.idleMs),
                  );
            if (!task) {
              sawEmpty = true;
              break;
            }
            if (execution) checkWorkClaim(task, execution.limits);
            this.launch(task.id, task.execution, task.publication);
          }
        } while (this.pumpAgain && !this.stopping);
      } catch (error) {
        this.options.log.error({ error: errorMessage(error) }, "claiming work failed");
      } finally {
        this.pumping = false;
      }
      // The claim skips rows another transaction holds a lock on, so a task that
      // was being written to at that instant looks like an empty queue. Look once
      // more shortly after, instead of leaving it to the fallback poll.
      if (sawEmpty && !settling && !this.stopping && !this.settle) {
        this.settle = setTimeout(() => {
          this.settle = null;
          this.pump(true);
        }, this.options.settleMs ?? 250);
      }
      if (sawEmpty && settling && !this.stopping && this.active.size === 0) {
        this.options.onIdle?.();
      }
    })();
  }

  private launch(
    taskId: string,
    execution?: ExecutionClaim,
    publication?: WorkClaim["publication"],
  ): void {
    const controller = new AbortController();
    const done = (
      publication
        ? this.options.execution!.publish!(publication, controller.signal).catch(() =>
            this.options.log.error({ taskId }, "Publication interrupted"),
          )
        : execution
          ? this.options
              .execution!.run(execution, controller.signal)
              .catch(() => this.options.log.error({ taskId }, "Execution interrupted"))
          : this.execute(taskId, controller)
    ).finally(() => {
      this.active.delete(taskId);
      // Never reuse a GitLab draft job across private work and legacy process tasks.
      const limits = this.options.execution?.limits;
      if ((limits?.gitlabDraftsOnly || limits?.devProcessRepos) && this.options.onIdle) {
        this.options.onIdle();
      } else if (!this.stopping) this.pump();
    });
    this.active.set(taskId, { controller, done });
  }

  private async execute(taskId: string, controller: AbortController): Promise<void> {
    const { store, workerId, leaseMs, log } = this.options;
    let lastBeat = Date.now();
    const beat = async () => {
      try {
        const heartbeat = await store.heartbeat(taskId, workerId, leaseMs);
        lastBeat = Date.now();
        if (controller.signal.aborted) return;
        if (!heartbeat.owned) controller.abort(LEASE_LOST_REASON);
        else if (heartbeat.cancelRequested) controller.abort(CANCEL_REASON);
      } catch (error) {
        log.warn({ taskId, error: errorMessage(error) }, "heartbeat failed");
        // Without a heartbeat the lease runs out and another worker takes the task;
        // stop before two workers are on it.
        if (Date.now() - lastBeat > leaseMs && !controller.signal.aborted) {
          controller.abort(LEASE_LOST_REASON);
        }
      }
    };
    // Keep renewing the lease during cleanup. Heartbeats also cover a missed
    // notification or an older service without the long poll.
    const finished = new AbortController();
    const signal = AbortSignal.any([finished.signal, controller.signal]);
    void store.waitForCancel(taskId, workerId, signal).then(
      (cancel) => {
        if (cancel && !signal.aborted) controller.abort(CANCEL_REASON);
      },
      (error: unknown) => {
        if (!signal.aborted)
          log.warn({ taskId, error: errorMessage(error) }, "cancellation listener failed");
      },
    );
    const timer = setInterval(
      () => void beat(),
      this.options.heartbeatMs ?? Math.min(leaseMs / 3, 10_000),
    );

    log.info({ taskId }, "task claimed");
    try {
      const outcome = await this.options.run(taskId, controller.signal);
      log.info({ taskId, outcome }, "task run ended");
      if (this.options.idleMs && outcome !== "interrupted") {
        this.warm = { taskId, until: Date.now() + this.options.idleMs };
      }
      if (outcome === "interrupted" && controller.signal.reason === SHUTDOWN_REASON) {
        // Hand it straight back instead of making the next worker wait out the lease.
        const task = await store.updateTask(taskId, { status: "queued" });
        if (task.status === "cancelled") return;
        await store.appendEvent(taskId, "task.log", {
          message: "Worker shutting down; task returned to the queue.",
        });
      }
    } catch (error) {
      // The pipeline records its own failures; reaching here means it could not even
      // do that (database down). Keep the lease untouched: when it runs out, lease
      // recovery requeues the task and counts the attempt.
      log.error({ taskId, error: errorMessage(error) }, "task run crashed");
    } finally {
      finished.abort();
      clearInterval(timer);
    }
  }
}

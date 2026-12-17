import { CANCEL_REASON, type RunOutcome, type RunnerStore } from "@af/core";
import { InMemoryStore } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LEASE_LOST_REASON, SHUTDOWN_REASON, Worker, type WorkerOptions } from "../src/worker";

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Resolves with the abort reason once the signal fires. */
function aborted(signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(signal.reason);
    else signal.addEventListener("abort", () => resolve(signal.reason), { once: true });
  });
}

it("tolerates a missed heartbeat but stops without writing once the last renewed lease expires", async () => {
  vi.useFakeTimers();
  const memory = new InMemoryStore();
  const task = memory.addTask(memory.addUser("owner@example.com"), "work");
  const offline = new Error("cannot reach store");
  const store = Object.assign(memory, {
    onTaskQueued: async () => async () => undefined,
    recoverExpired: async () => 0,
    claimNextTask: vi
      .fn<RunnerStore["claimNextTask"]>()
      .mockResolvedValueOnce(task)
      .mockResolvedValue(null),
    heartbeat: vi
      .fn<RunnerStore["heartbeat"]>()
      .mockRejectedValueOnce(offline)
      .mockResolvedValueOnce({ owned: true, cancelRequested: false })
      .mockRejectedValue(offline),
    pollWarmTask: vi.fn<RunnerStore["pollWarmTask"]>().mockResolvedValue("gone"),
    waitForCancel: async () => false,
    holdsLease: async () => false,
  });
  const reasons: unknown[] = [];
  const worker = new Worker({
    store,
    workerId: "worker",
    concurrency: 1,
    heartbeatMs: 100,
    leaseMs: 350,
    maxAttempts: 3,
    log: quiet,
    async run(_id, signal) {
      reasons.push(await aborted(signal));
      return "interrupted";
    },
  });
  try {
    await worker.start();
    // The beat at 200ms renewed the lease until 550ms, beyond its original 350ms.
    await vi.advanceTimersByTimeAsync(500);
    expect(worker.currentTask).toBe(task.id);
    expect(reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(reasons).toEqual([LEASE_LOST_REASON]);
    expect(store.pollWarmTask).not.toHaveBeenCalled();
    expect(worker.activeCount).toBe(0);
    expect(await store.getTask(task.id)).toEqual(task);
    expect(store.eventsOf(task.id)).toEqual([]);
  } finally {
    await worker.stop();
    vi.useRealTimers();
  }
});

describe.skipIf(!hasTestDatabase)("worker loop", () => {
  let db: TestDatabase;
  let userId: string;
  const workers: Worker[] = [];

  beforeAll(async () => {
    db = await createTestDatabase();
    const user = await db.store.upsertUser({
      email: "dev@example.com",
      displayName: "Dev",
      isAdmin: false,
      scmLogins: {},
    });
    userId = user.id;
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
    await db.pool.query(
      "UPDATE tasks SET status = 'cancelled' WHERE status IN ('queued', 'running')",
    );
  });

  afterAll(async () => {
    await db.cleanup();
  });

  const submit = (title: string) =>
    db.store.createTask({ requesterId: userId, prompt: title, title, options: {} });
  const statusOf = async (id: string) => (await db.store.getTask(id))!.status;

  async function start(
    run: WorkerOptions["run"],
    overrides: Partial<WorkerOptions> = {},
  ): Promise<Worker> {
    const worker = new Worker({
      store: db.store,
      run,
      workerId: `w-${workers.length}-${Math.random().toString(36).slice(2, 8)}`,
      concurrency: 2,
      leaseMs: 5000,
      maxAttempts: 3,
      log: quiet,
      pollMs: 60_000,
      heartbeatMs: 50,
      recoverMs: 100,
      ...overrides,
    });
    workers.push(worker);
    await worker.start();
    return worker;
  }

  /** A pipeline stand-in that finishes the task the way the real one does. */
  const complete = async (taskId: string): Promise<RunOutcome> => {
    await db.store.updateTask(taskId, { status: "completed", phase: "done" });
    return "completed";
  };

  it("picks up work already queued and work queued later, without polling", async () => {
    const before = await submit("before start");
    await start(complete);
    await expect.poll(() => statusOf(before.id)).toBe("completed");

    const after = await submit("after start");
    await expect.poll(() => statusOf(after.id)).toBe("completed");
  });

  it("never runs more tasks at once than its concurrency", async () => {
    let running = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const worker = await start(async (taskId) => {
      peak = Math.max(peak, ++running);
      await new Promise<void>((resolve) => gates.push(resolve));
      running--;
      return complete(taskId);
    });
    const tasks = await Promise.all(["a", "b", "c", "d"].map(submit));

    await expect.poll(() => gates.length).toBe(2);
    expect(worker.activeCount).toBe(2);
    // Release all four, waiting for each to arrive: on a slow machine the next task
    // may not have reached its gate yet when the one before it is let go.
    for (let released = 0; released < tasks.length; released++) {
      await expect.poll(() => gates.length).toBeGreaterThan(0);
      expect(worker.activeCount).toBeLessThanOrEqual(2);
      gates.shift()!();
    }
    await expect
      .poll(async () => (await Promise.all(tasks.map((t) => statusOf(t.id)))).join())
      .toBe("completed,completed,completed,completed");
    expect(peak).toBe(2);
  });

  it("stops only the cancelled run before the next heartbeat", async () => {
    const stopped: string[] = [];
    await start(
      async (id, signal) => {
        if ((await aborted(signal)) !== CANCEL_REASON) return "interrupted";
        stopped.push(id);
        await db.store.updateTask(id, { status: "cancelled" });
        return "cancelled";
      },
      { heartbeatMs: 60_000 },
    );
    const task = await submit("stop");
    const other = await submit("keep");
    await expect.poll(() => statusOf(other.id)).toBe("running");
    await db.store.requestCancel(task.id);
    await expect.poll(() => statusOf(task.id)).toBe("cancelled");
    expect(stopped).toEqual([task.id]);
    expect(await statusOf(other.id)).toBe("running");
  });

  it("still cancels through heartbeats if the notification is missed", async () => {
    const store = Object.create(db.store) as typeof db.store;
    store.waitForCancel = async () => {
      throw new Error("no listener");
    };
    const reasons: unknown[] = [];
    await start(
      async (taskId, signal) => {
        reasons.push(await aborted(signal));
        await db.store.updateTask(taskId, { status: "cancelled" });
        return "cancelled";
      },
      { store },
    );
    const task = await submit("cancel me");
    await expect.poll(() => statusOf(task.id)).toBe("running");

    const requested = await db.store.requestCancel(task.id);
    expect(requested.status).toBe("running");
    await expect.poll(() => statusOf(task.id)).toBe("cancelled");
    expect(reasons).toEqual([CANCEL_REASON]);
  });

  it("returns interrupted tasks to the queue on shutdown, for another worker to finish", async () => {
    const reasons: unknown[] = [];
    const first = await start(async (_taskId, signal) => {
      reasons.push(await aborted(signal));
      return "interrupted";
    });
    const task = await submit("survive a deploy");
    await expect.poll(() => statusOf(task.id)).toBe("running");

    await first.stop();
    expect(reasons).toEqual([SHUTDOWN_REASON]);
    expect(await statusOf(task.id)).toBe("queued");

    await start(complete);
    await expect.poll(() => statusOf(task.id), { timeout: 5000 }).toBe("completed");
    const events = await db.store.listEvents(task.id, 0, 100);
    expect(
      events.some(
        (e) => e.type === "task.log" && String(e.payload.message).includes("shutting down"),
      ),
    ).toBe(true);
  });

  it("hands back a task it claimed while it was being stopped", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let claiming!: () => void;
    const claimed = new Promise<void>((resolve) => (claiming = resolve));
    // A claim still on its way to the database when the stop comes.
    const store = Object.create(db.store) as typeof db.store;
    store.claimNextTask = async (...args) => {
      claiming();
      await gate;
      return db.store.claimNextTask(...args);
    };
    const reasons: unknown[] = [];
    const task = await submit("claimed during shutdown");
    const worker = await start(
      async (_taskId, signal) => {
        reasons.push(await aborted(signal));
        return "interrupted";
      },
      { store },
    );
    await claimed;

    const stopped = worker.stop();
    release();
    await stopped;
    expect(reasons).toEqual([SHUTDOWN_REASON]);
    expect(await statusOf(task.id)).toBe("queued");
  });

  it("stops working on a task whose lease another worker took", async () => {
    const reasons: unknown[] = [];
    await start(async (_taskId, signal) => {
      reasons.push(await aborted(signal));
      return "interrupted";
    });
    const task = await submit("stolen");
    await expect.poll(() => statusOf(task.id)).toBe("running");

    await db.pool.query("UPDATE tasks SET locked_by = 'someone-else' WHERE id = $1", [task.id]);
    await expect.poll(() => reasons).toEqual([LEASE_LOST_REASON]);
    // The other worker owns it now: this one must not requeue or release it.
    const { rows } = await db.pool.query<{ status: string; locked_by: string }>(
      "SELECT status, locked_by FROM tasks WHERE id = $1",
      [task.id],
    );
    expect(rows[0]).toEqual({ status: "running", locked_by: "someone-else" });
  });

  it("recovers a task whose worker died mid-run", async () => {
    const task = await submit("orphan");
    // A worker that claimed the task and then vanished: lease already expired.
    await db.store.claimNextTask("dead-worker", 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await start(complete);
    await expect.poll(() => statusOf(task.id)).toBe("completed");
    expect((await db.store.getTask(task.id))!.attempts).toBe(1);
  });

  it("survives a pipeline that throws, and the task is retried once its lease runs out", async () => {
    const calls: string[] = [];
    await start(
      async (taskId) => {
        calls.push(taskId);
        if (calls.length === 1) throw new Error("database went away");
        return complete(taskId);
      },
      { leaseMs: 300, heartbeatMs: 10_000 },
    );
    const broken = await submit("first");
    await expect.poll(() => calls.length).toBe(1);
    const fine = await submit("second");
    await expect.poll(() => statusOf(fine.id)).toBe("completed");

    await expect.poll(() => statusOf(broken.id), { timeout: 5000 }).toBe("completed");
    expect((await db.store.getTask(broken.id))!.attempts).toBe(1);
    expect(calls.filter((id) => id === broken.id)).toHaveLength(2);
  });
});

import { initialState, loadEnv, managedWorkspaceRoute, type RunOutcome } from "@af/core";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Dispatcher, type DispatcherOptions } from "../src/dispatcher";
import { cloudRunJobLauncher, createRunnerLauncher } from "../src/runners";
import { Worker } from "../src/worker";

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe.skipIf(!hasTestDatabase)("dispatcher", () => {
  let db: TestDatabase;
  let userId: string;
  const dispatchers: Dispatcher[] = [];
  const runners: Worker[] = [];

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
    await Promise.all(dispatchers.splice(0).map((dispatcher) => dispatcher.stop()));
    await Promise.all(runners.splice(0).map((runner) => runner.stop()));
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

  async function dispatch(
    launch: DispatcherOptions["launch"],
    overrides: Partial<DispatcherOptions> = {},
  ): Promise<Dispatcher> {
    const dispatcher = new Dispatcher({
      store: db.store,
      launch,
      maxRunners: 4,
      maxAttempts: 3,
      startGraceMs: 60_000,
      log: quiet,
      pollMs: 50,
      recoverMs: 100,
      retryMs: 100,
      ...overrides,
    });
    dispatchers.push(dispatcher);
    await dispatcher.start();
    return dispatcher;
  }

  /** A runner as a job would be: a worker that does what is queued and stops when idle. */
  function runner(
    run: (taskId: string, signal: AbortSignal) => Promise<RunOutcome>,
  ): Promise<void> {
    return new Promise((idle) => {
      const worker = new Worker({
        store: db.store,
        run,
        workerId: `runner-${Math.random().toString(36).slice(2, 8)}`,
        concurrency: 1,
        leaseMs: 5000,
        maxAttempts: 3,
        log: quiet,
        pollMs: 60_000,
        heartbeatMs: 50,
        settleMs: 20,
        onIdle: () => void worker.stop().then(idle),
      });
      runners.push(worker);
      void worker.start();
    });
  }

  const complete = async (taskId: string): Promise<RunOutcome> => {
    await db.store.updateTask(taskId, { status: "completed", phase: "done" });
    return "completed";
  };

  it("reuses the same runner for a follow-up and yields the only slot to a new job", async () => {
    const tasks: string[] = [];
    let launches = 0;
    let exits = 0;
    await dispatch(
      async () => {
        const workerId = `warm-${++launches}`;
        const worker = new Worker({
          store: db.store,
          workerId,
          concurrency: 1,
          leaseMs: 5000,
          maxAttempts: 3,
          log: quiet,
          idleMs: 60_000,
          pollMs: 20,
          run: async (id) => {
            tasks.push(workerId + id);
            return complete(id);
          },
          onIdle: () => {
            exits++;
            void worker.stop();
          },
        });
        runners.push(worker);
        await worker.start();
        return workerId;
      },
      { maxRunners: 1 },
    );
    const first = await submit("first");
    await expect.poll(() => statusOf(first.id)).toBe("completed");
    await db.store.postMessage(first.id, "change it");
    await expect.poll(() => statusOf(first.id)).toBe("completed");
    expect(launches).toBe(1);
    const second = await submit("second");
    await expect.poll(() => statusOf(second.id)).toBe("completed");
    await expect.poll(() => exits).toBeGreaterThanOrEqual(1);
    expect(tasks).toEqual(["warm-1" + first.id, "warm-1" + first.id, "warm-2" + second.id]);
  });

  it("keeps a visible checkout past its original timeout and releases it on request", async () => {
    const task = await submit("extended");
    let exited = false;
    const worker = new Worker({
      store: db.store,
      workerId: "extended",
      runnerId: "execution",
      concurrency: 1,
      leaseMs: 5000,
      maxAttempts: 3,
      log: quiet,
      idleMs: 1000,
      pollMs: 25,
      workspaceReady: () => true,
      run: complete,
      onIdle: () => {
        exited = true;
        void worker.stop();
      },
    });
    runners.push(worker);
    await worker.start();
    await expect.poll(async () => (await db.store.getTask(task.id))?.warmExpiresAt).toBeDefined();
    const deadline = (await db.store.getTask(task.id))!.warmExpiresAt!;
    const extended = await db.store.extendWorkspace(task.id, deadline);
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(exited).toBe(false);
    expect(worker.assignedTask).toBe(task.id);
    await db.store.releaseWorkspace(task.id, extended.warmExpiresAt!);
    await expect.poll(() => exited).toBe(true);
  });

  it("expires a warm runner without taking another task", async () => {
    const task = await submit("short window");
    let exited = false;
    const worker = new Worker({
      store: db.store,
      workerId: "short",
      concurrency: 1,
      leaseMs: 5000,
      maxAttempts: 3,
      log: quiet,
      idleMs: 100,
      pollMs: 20,
      run: complete,
      onIdle: () => {
        exited = true;
        void worker.stop();
      },
    });
    runners.push(worker);
    await worker.start();
    await expect.poll(() => exited).toBe(true);
    expect(await statusOf(task.id)).toBe("completed");
    expect(await db.store.holdsLease(task.id, "short", true)).toBe(false);
  });

  it("starts just one runner across dispatchers, a title change and a restart", async () => {
    const task = await db.store.createTask({
      requesterId: userId,
      prompt: "Update this project to Rust.",
      title: "Update this project to Rust.",
      options: {},
      state: initialState(),
    });
    let launches = 0;
    const launch = async () => `starting-${++launches}`;
    const polls = vi.spyOn(db.store, "trimWarmRunners");
    try {
      const pair = await Promise.all([dispatch(launch), dispatch(launch)]);
      await expect.poll(() => polls.mock.calls.length).toBeGreaterThanOrEqual(4);
      await db.store.finishOpeningTitle(task.id, task.title, "Update project to Rust");
      expect((await db.store.getTask(task.id))?.title).toBe("Update project to Rust");
      polls.mockClear();
      await expect.poll(() => polls.mock.calls.length).toBeGreaterThanOrEqual(4);
      await Promise.all(pair.map((dispatcher) => dispatcher.stop()));
      expect(launches).toBe(1);

      polls.mockClear();
      await dispatch(launch);
      await expect.poll(() => polls.mock.calls.length).toBeGreaterThan(0);
      expect(launches).toBe(1);
      expect(await db.store.runnersForTask(task.id)).toHaveLength(1);
      expect((await db.store.claimNextTask("arrived", 5000))?.id).toBe(task.id);
    } finally {
      polls.mockRestore();
    }
  });

  it("starts one runner per queued task, and the runners do the work and leave", async () => {
    let launched = 0;
    const ended: Promise<void>[] = [];
    // Keep all three tasks in progress so a fast worker cannot drain a second
    // task before its launch is reserved.
    const tasks = await Promise.all(["a", "b", "c"].map(submit));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await dispatch(async () => {
      ended.push(
        runner(async (taskId) => {
          await gate;
          return complete(taskId);
        }),
      );
      return `r${++launched}`;
    });
    try {
      await expect
        .poll(async () => (await Promise.all(tasks.map((t) => statusOf(t.id)))).join())
        .toBe("running,running,running");
    } finally {
      release();
    }
    await expect
      .poll(async () => (await Promise.all(tasks.map((t) => statusOf(t.id)))).join())
      .toBe("completed,completed,completed");
    await Promise.all(ended);
    // Several looks at the queue went by; no task got a second runner.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(launched).toBe(3);
  });

  it("never has more runners than its limit, and catches up as they finish", async () => {
    const gates: (() => void)[] = [];
    let launched = 0;
    await dispatch(
      async () => {
        launched++;
        void runner(async (taskId, signal) => {
          // Stopping the runner opens its gate too, so a failed test leaves nothing waiting.
          await new Promise<void>((resolve) => {
            gates.push(resolve);
            signal.addEventListener("abort", () => resolve());
          });
          if (signal.aborted) return "interrupted";
          return complete(taskId);
        });
        return "r";
      },
      { maxRunners: 2 },
    );
    // One after another: tasks submitted at once can commit out of order, and a runner
    // takes the oldest, not necessarily the one the dispatcher saw first.
    const tasks: Awaited<ReturnType<typeof submit>>[] = [];
    for (const title of ["a", "b", "c", "d"]) tasks.push(await submit(title));
    await expect.poll(() => gates.length).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(launched).toBe(2);
    for (let released = 0; released < tasks.length; released++) {
      await expect.poll(() => gates.length).toBeGreaterThan(0);
      gates.shift()!();
    }
    await expect
      .poll(async () => (await Promise.all(tasks.map((t) => statusOf(t.id)))).join())
      .toBe("completed,completed,completed,completed");
  });

  it("starts another runner when the first never takes the task", async () => {
    let launched = 0;
    await dispatch(
      async () => {
        // The first runner is lost on the way.
        if (++launched > 1) void runner(complete);
        return "r";
      },
      { startGraceMs: 150 },
    );
    const task = await submit("lost runner");
    await expect.poll(() => statusOf(task.id)).toBe("completed");
    expect(launched).toBe(2);
  });

  it("says so on the task, once, when runners start but never take it", async () => {
    let launched = 0;
    await dispatch(
      async () => {
        // Runners that leave at once, as ones with the wrong image do.
        if (++launched > 3) void runner(complete);
        return "r";
      },
      { startGraceMs: 100 },
    );
    const task = await submit("runners leave");
    await expect.poll(() => statusOf(task.id), { timeout: 5000 }).toBe("completed");
    expect(launched).toBeGreaterThan(3);
    const events = await db.store.listEvents(task.id, 0, 100);
    const told = events.filter((event) =>
      String(event.payload["message"]).includes("did not take it within"),
    );
    expect(told).toHaveLength(1);
  });

  it("starts a runner again for a task that went back in the queue", async () => {
    let launched = 0;
    await dispatch(async () => {
      launched++;
      void runner(async (taskId) => {
        if (launched === 1) {
          // What the pipeline does when it needs a person: the task waits, the runner leaves.
          await db.store.requestInput(taskId, {
            kind: "repo_confirmation",
            question: "Which one?",
            options: [],
            details: {},
          });
          return "awaiting_input";
        }
        return complete(taskId);
      });
      return "r";
    });
    const task = await submit("ask first");
    await expect.poll(() => statusOf(task.id)).toBe("awaiting_input");
    const pending = (await db.store.getPendingInput(task.id))!;
    await db.store.answerInput(task.id, pending.id, { text: "That one" });
    await expect.poll(() => statusOf(task.id)).toBe("completed");
    expect(launched).toBe(2);
  });

  it("says so on the task when a runner cannot be started, once, and keeps trying", async () => {
    let attempts = 0;
    await dispatch(async () => {
      if (++attempts < 3) throw new Error("HTTP 403 permission denied");
      void runner(complete);
      return "r";
    });
    const task = await submit("no permission yet");
    await expect.poll(() => statusOf(task.id)).toBe("completed");
    const events = await db.store.listEvents(task.id, 0, 100);
    const told = events.filter(
      (event) =>
        event.type === "task.log" &&
        String(event.payload["message"]).includes("Could not start a runner"),
    );
    expect(told).toHaveLength(1);
    expect(String(told[0]!.payload["message"])).toContain("HTTP 403");
  });

  it("recovers a task whose runner died, and starts a new runner for it", async () => {
    const task = await submit("runner dies");
    await db.store.claimNextTask("dead-runner", 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    let launched = 0;
    await dispatch(async () => {
      launched++;
      void runner(complete);
      return "r";
    });
    await expect.poll(() => statusOf(task.id)).toBe("completed");
    expect(launched).toBe(1);
    expect((await db.store.getTask(task.id))!.attempts).toBe(1);
  });
});

describe("cloud run job launcher", () => {
  const job = "projects/p/locations/us-east4/jobs/runner";

  it("runs the job as the service account and names the execution", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const launch = cloudRunJobLauncher({
      job,
      apiUrl: "https://run.example/",
      token: async () => "tok",
      fetch: async (url, init) => {
        calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init! });
        return Response.json({
          name: "projects/p/locations/us-east4/operations/op1",
          metadata: { name: `${job}/executions/runner-abc12` },
        });
      },
    });
    expect(await launch(managedWorkspaceRoute)).toBe("runner-abc12");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://run.example/v2/${job}:run`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBe("{}");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer tok");
  });

  it("rejects a missing job before reaching any external service", () => {
    const env = loadEnv({ AF_WORKER_MODE: "dispatch", AF_RUNNER: "cloud-run-job" });
    expect(() => createRunnerLauncher(env, quiet.info)).toThrow(/AF_RUNNER_CLOUD_RUN_JOB/);
  });

  it.each([
    ['{"name":"operations/operation-id"}', "operation-id"],
    ['{"metadata":{}}', null],
    ["no body", null],
  ])("accepts a successful launch even without execution metadata (%s)", async (body, expected) => {
    const launch = cloudRunJobLauncher({
      job,
      apiUrl: "https://run.example",
      token: async () => "tok",
      fetch: async () => new Response(body),
    });
    expect(await launch()).toBe(expected);
  });

  it("says what to fix when Cloud Run refuses or cannot be reached", async () => {
    const refused = (status: number) =>
      cloudRunJobLauncher({
        job,
        apiUrl: "https://run.example",
        token: async () => "tok",
        fetch: async () => new Response('{"error":{"message":"nope"}}', { status }),
      })();
    await expect(refused(503)).rejects.toThrow(/HTTP 503.*nope/);
    await expect(refused(403)).rejects.toThrow(/HTTP 403.*roles\/run\.jobsExecutor/s);
    await expect(refused(404)).rejects.toThrow(/HTTP 404.*AF_RUNNER_CLOUD_RUN_JOB/s);
    await expect(
      cloudRunJobLauncher({
        job,
        apiUrl: "https://run.example",
        token: async () => "tok",
        fetch: async () => {
          throw new Error("connect ETIMEDOUT");
        },
      })(),
    ).rejects.toThrow(/Could not reach the Cloud Run API.*ETIMEDOUT/);
  });
});

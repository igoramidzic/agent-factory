/**
 * A runner without a database: the real worker and pipeline on one side, the real
 * API and PostgreSQL on the other, and only HTTP between them.
 */

import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { buildApp } from "@af/api";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { createSecretRunnerAuth } from "@af/api/runner-auth";
import { createClient } from "@af/client";
import {
  RUNNER_PROTOCOL,
  StoreError,
  runTask,
  type MachineUsage,
  type PipelineConfig,
  type PipelineDeps,
  type Task,
} from "@af/core";
import {
  FakeScm,
  LocalSandboxProvider,
  ScriptedModel,
  createGitFixture,
  type GitFixture,
} from "@af/core/testing";
import { appliedMigrations, syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { RemoteStore, type RemoteStoreOptions } from "../src/remote-store";
import { startReporter } from "../src/reporter";
import { cloudRunJobLauncher } from "../src/runners";
import { Worker } from "../src/worker";

const SECRET = "a-shared-secret-for-the-tests";
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

const pipeline: PipelineConfig = {
  authorModel: "author-model",
  reviewerModel: "reviewer-model",
  effort: "low",
  maxReviewRounds: 3,
  maxCheckFixAttempts: 2,
  authorMaxTurns: 10,
  reviewerMaxTurns: 10,
  verifyTimeoutMs: 30_000,
  baseline: "eager",
  parallelChecks: true,
  branchPrefix: "agent-factory/",
  sandboxImage: "unused",
};

describe.skipIf(!hasTestDatabase)("a runner without a database", () => {
  let db: TestDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let url: string;
  let fixture: GitFixture;
  let userId: string;
  let strangerId: string;

  const remote = (options: Partial<RemoteStoreOptions> = {}) =>
    new RemoteStore({
      url,
      workerId: `runner-${randomUUID()}`,
      token: () => Promise.resolve(SECRET),
      retryMs: [1, 1, 1],
      ...options,
    });
  const submit = (prompt: string) =>
    db.store.createTask({ requesterId: userId, prompt, title: prompt, options: {} });
  const claim = async (store: RemoteStore): Promise<Task> => {
    await submit("something");
    return (await store.claimNextTask("", 60_000))!;
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(
      db.pool,
      {
        version: 1,
        defaults: { scmProvider: "gitlab" },
        users: ["dev", "other"].map((name) => ({
          email: `${name}@example.com`,
          name,
          admin: false,
          scm: {},
        })),
        tlas: [
          {
            key: "PAY",
            name: "Payments",
            description: "",
            submission: "members",
            members: ["dev@example.com"],
            repos: [
              {
                name: "greeter",
                slug: "acme/greeter",
                description: "Greeting service",
                aliases: [],
                readOnly: false,
              },
              // Another choice for a legacy task without a selection.
              {
                name: "runbooks",
                slug: "acme/runbooks",
                description: "On-call docs",
                aliases: [],
                readOnly: false,
              },
            ],
          },
        ],
      },
      { scmProvider: "gitlab" },
    );
    userId = (await db.store.findUserByEmail("dev@example.com"))!.id;
    strangerId = (await db.store.findUserByEmail("other@example.com"))!.id;
    fixture = await createGitFixture({
      "greet.txt": "hello\n",
      ".agent-factory.yml": 'verify:\n  - "! grep -q broken greet.txt"\n',
    });
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      runners: {
        auth: createSecretRunnerAuth(SECRET),
        migrations: () => appliedMigrations(db.pool),
        gitlabToken: (id) => Promise.resolve(`token of ${id}`),
      },
      dispatch: {
        max: 4,
        startGraceMs: 60_000,
        usage: () => ({ cpus: 1, cpuPercent: 3, memUsedMb: 250, memLimitMb: 1024 }),
      },
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await db.pool.query(
      "UPDATE tasks SET status = 'cancelled', locked_by = NULL WHERE status IN ('queued', 'running', 'awaiting_input')",
    );
  });

  afterAll(async () => {
    await app.close();
    await fixture.cleanup();
    await db.cleanup();
  });

  const assignedApp = async () => {
    const server = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      runners: {
        auth: createSecretRunnerAuth(SECRET),
        assigned: { store: db.store, leaseMs: 30_000 },
        migrations: () => appliedMigrations(db.pool),
        gitlabToken: async (id) => "token of " + id,
      },
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    return { server, url: "http://127.0.0.1:" + (server.server.address() as AddressInfo).port };
  };

  const dispatch = async (taskId: string) => {
    const job = "projects/p/locations/us-east4/jobs/runner";
    const execution = "run-" + randomUUID();
    let grant = "";
    const launch = cloudRunJobLauncher({
      job,
      apiUrl: "https://run.example",
      token: async () => "dispatcher",
      assignment: { store: db.store, graceMs: 60_000 },
      fetch: async (_, init) => {
        const body = JSON.parse(init?.body as string) as {
          overrides: { containerOverrides: [{ env: [{ value: string }] }] };
        };
        const env = body.overrides.containerOverrides[0].env;
        expect(env).toEqual([{ name: "AF_RUNNER_GRANT", value: env[0].value }]);
        grant = env[0].value;
        expect(grant).toMatch(/^[A-Za-z0-9_-]{43}$/);
        return Response.json({ metadata: { name: job + "/executions/" + execution } });
      },
    });
    expect(await launch(taskId)).toBe(execution);
    expect(await launch(taskId)).toBe(false);
    return grant;
  };

  it("binds a Cloud Run execution to one task across replicas and refuses stale or forged calls", async () => {
    const first = await assignedApp();
    const second = await assignedApp();
    try {
      const unrelated = await submit("oldest in queue");
      const [repo, other] = await db.store.listReposForUser(userId);
      const task = await db.store.createTask({
        requesterId: userId,
        repo: repo!,
        prompt: "mine",
        title: "mine",
        options: {},
      });
      const grant = await dispatch(task.id);
      const opts = { url: first.url, workerId: "same-label", grant };
      const impostor = remote({ ...opts, grant: "a".repeat(43) });
      await expect(remote({ url: first.url }).claimNextTask("", 1000)).rejects.toThrow(
        "Missing runner assignment",
      );
      expect(await impostor.claimNextTask("", 1000)).toBeNull();
      let lose = true;
      let replica = first.url;
      const mine = remote({
        ...opts,
        fetch: async (...args) => {
          const result = await fetch((args[0] as string).replace(first.url, replica), args[1]);
          if (lose) {
            lose = false;
            await result.text();
            throw new Error("lost response");
          }
          return result;
        },
      });
      expect(await mine.claimNextTask("", 1)).toMatchObject({ id: task.id, status: "running" });
      expect(await remote(opts).claimNextTask("", 60_000)).toBeNull();
      expect((await db.store.getTask(unrelated.id))?.status).toBe("queued");
      expect(await mine.listReposForUser(userId)).toEqual([repo]);
      await expect(
        mine.reportRunner({
          id: "other-execution",
          taskId: task.id,
          startedAt: new Date(),
          ended: false,
          usage: { cpus: 1, cpuPercent: 0, memUsedMb: 0, memLimitMb: 512 },
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      await expect(mine.getUser(strangerId)).rejects.toThrow("only about its task's requester");
      expect(await mine.holdsLease(task.id, "same-label")).toBe(true);
      expect(await impostor.holdsLease(task.id, "same-label")).toBe(false);
      expect(await mine.getRepo(other!.id)).toBeNull();
      await expect(
        mine.updateTask(task.id, { repoId: other!.id, tlaId: other!.tlaId }),
      ).rejects.toThrow("Invalid repository");
      await expect(mine.appendEvent(task.id, "user.message", { text: "forged" })).rejects.toThrow();
      await expect(mine.getTask(unrelated.id)).rejects.toMatchObject({ code: "conflict" });
      await expect(impostor.gitlabToken(task.id)).rejects.toMatchObject({ code: "conflict" });
      expect(await impostor.heartbeat(task.id, "same-label", 999_999)).toMatchObject({
        owned: false,
      });
      lose = true;
      const event = await mine.appendEvent(task.id, "task.log", { message: "once" });
      expect(
        (await db.store.listEvents(task.id, 0, 50)).filter((e) => e.type === "task.log"),
      ).toEqual([event]);
      await expect(remote(opts).gitlabToken(task.id)).rejects.toMatchObject({ code: "conflict" });
      replica = second.url;
      expect(await mine.gitlabToken(task.id)).toBe("token of " + userId);
      await mine.saveCheckpoint(task.id, { baseSha: "sha", patch: "data" });
      expect(await mine.loadCheckpoint(task.id)).toMatchObject({ patch: "data" });
      await db.pool.query(
        "UPDATE tasks SET lease_expires_at = now() - interval '1 second' WHERE id = $1",
        [task.id],
      );
      expect(await mine.heartbeat(task.id, "", 60_000)).toMatchObject({ owned: false });
      await expect(mine.loadCheckpoint(task.id)).rejects.toMatchObject({ code: "conflict" });
      await expect(mine.saveTranscript(task.id, "author", [])).rejects.toMatchObject({
        code: "conflict",
      });
      await db.store.recoverExpired(3);
      const replacement = remote({ url: second.url, grant: await dispatch(task.id) });
      expect((await replacement.claimNextTask("", 1000))?.id).toBe(task.id);
      await expect(mine.updateTask(task.id, { title: "stale" })).rejects.toMatchObject({
        code: "conflict",
      });
      await replacement.updateTask(task.id, { status: "completed" });
      await expect(replacement.gitlabToken(task.id)).rejects.toMatchObject({ code: "conflict" });
      await replacement.appendEvent(task.id, "task.completed", {});
      await expect(replacement.appendEvent(task.id, "task.completed", {})).rejects.toMatchObject({
        code: "conflict",
      });
    } finally {
      await first.server.close();
      await second.server.close();
    }
  });

  it.each([true, false])(
    "does a whole task, question included (assigned: %s)",
    async (assigned) => {
      const scm = new FakeScm({ "acme/greeter": fixture });
      const sandboxes = new LocalSandboxProvider();
      const models = new ScriptedModel((agent) => {
        return agent === "author"
          ? [
              [{ tool: "write_file", input: { path: "greet.txt", content: "hi there\n" } }],
              [
                {
                  tool: "submit_work",
                  input: {
                    title: "Friendlier greeting",
                    summary: "Said hi.",
                    testing: "ran checks",
                    responses: [],
                  },
                },
              ],
            ]
          : [
              [
                {
                  tool: "submit_review",
                  input: {
                    verdict: "approve",
                    summary: "Looks right.",
                    findings: [],
                    prior_findings: [],
                  },
                },
              ],
            ];
      });

      /** One execution of the job. */
      const execution = async () => {
        const target = assigned ? await assignedApp() : undefined;
        const store = target
          ? remote({ url: target.url, grant: await dispatch(task.id) })
          : remote();
        const deps: PipelineDeps = { store, scm, sandboxes, models, config: pipeline };
        await new Promise<void>((resolve, reject) => {
          const worker = new Worker({
            store,
            run: (taskId, signal) => runTask(deps, taskId, { signal }),
            workerId: "ignored: the store has it",
            concurrency: 1,
            leaseMs: 30_000,
            maxAttempts: 3,
            log: quiet,
            pollMs: 60_000,
            settleMs: 5,
            onIdle: () => void worker.stop().then(resolve, reject),
          });
          worker.start().catch(reject);
        }).finally(() => target?.server.close());
      };

      const task = await submit("make the greeting friendlier");
      await execution();
      const waiting = await db.store.getTask(task.id);
      expect(waiting).toMatchObject({ status: "awaiting_input", error: null });
      const question = (await db.store.getPendingInput(task.id))!;
      expect(question.options[0]).toMatchObject({ label: "PAY/greeter" });

      await db.store.answerInput(task.id, question.id, { choice: "1" });
      await execution();
      expect(await db.store.getTask(task.id)).toMatchObject({
        status: "completed",
        phase: "done",
        title: "Friendlier greeting",
        error: null,
      });
      expect(scm.pullRequests).toHaveLength(1);
      const types = (await db.store.listEvents(task.id, 0, 1000)).map((event) => event.type);
      expect(types).toContain("review.round");
      expect(types).toContain("task.completed");
      await Promise.all(sandboxes.created.map((sandbox) => sandbox.destroy()));
    },
  );

  it("gives back what the database gives, dates included", async () => {
    const store = remote();
    const task = await claim(store);
    expect(task).toEqual(await db.store.getTask(task.id));
    expect(task.createdAt).toBeInstanceOf(Date);

    const state = { at: "2026-01-02T03:04:05.000Z", nested: [1, null, { $date: "kept" }] };
    const updated = await store.updateTask(task.id, { state, title: "New", error: null });
    expect(updated).toEqual(await db.store.getTask(task.id));
    expect(updated.state).toEqual(state);

    const event = await store.appendEvent(task.id, "task.log", { message: "hello" });
    expect((await db.store.listEvents(task.id, event.seq - 1, 1))[0]).toEqual(event);

    expect(await store.loadTranscript(task.id, "author")).toBeNull();
    await store.saveTranscript(task.id, "author", [{ role: "user" }]);
    expect(await store.loadTranscript(task.id, "author")).toEqual([{ role: "user" }]);
    await store.saveTranscript(task.id, "author", null);
    expect(await store.loadTranscript(task.id, "author")).toBeNull();

    const [repo] = await store.listReposForUser(userId);
    expect(repo).toEqual((await db.store.listReposForUser(userId))[0]);
    expect(await store.getRepo(repo!.id)).toEqual(repo);
    expect(await store.getTla(repo!.tlaId)).toEqual(await db.store.getTla(repo!.tlaId));
    expect(await store.getUser(userId)).toEqual(await db.store.getUser(userId));
    expect(await store.latestAnswer(task.id, "escalation")).toBeNull();
    expect(await store.gitlabToken(task.id)).toBe(`token of ${userId}`);
  });

  it("carries a checkpoint of many megabytes", async () => {
    const store = remote();
    const task = await claim(store);
    const patch = Array.from({ length: 300_000 }, (_, i) => `+line "${i}"\tof a big change`).join(
      "\n",
    );
    expect(await store.loadCheckpoint(task.id)).toBeNull();
    await store.saveCheckpoint(task.id, { baseSha: "abc", patch });
    expect(await store.loadCheckpoint(task.id)).toEqual({ baseSha: "abc", patch });
  });

  it("does a call once when its answer is lost and it is sent again", async () => {
    let lose = 0;
    const store = remote({
      fetch: async (...args) => {
        const response = await fetch(...args);
        if (lose > 0) {
          lose -= 1;
          await response.text();
          throw new TypeError("fetch failed");
        }
        return response;
      },
    });
    await submit("first");
    await submit("second");
    lose = 2;
    const task = (await store.claimNextTask("", 60_000))!;
    expect(task.title).toBe("first");
    expect((await db.store.queueSnapshot(10)).queued).toHaveLength(1);

    lose = 2;
    const event = await store.appendEvent(task.id, "task.log", { message: "once" });
    const logged = (await db.store.listEvents(task.id, 0, 100)).filter(
      (entry) => entry.type === "task.log",
    );
    expect(logged).toEqual([event]);

    lose = 1;
    const question = { kind: "escalation" as const, question: "?", options: [], details: null };
    const asked = await store.requestInput(task.id, question);
    expect((await db.store.getPendingInput(task.id))!.id).toBe(asked.id);
  });

  it("lets a runner touch only the task it holds, and its requester", async () => {
    const mine = remote();
    const other = remote();
    const task = await claim(mine);
    await expect(other.updateTask(task.id, { title: "stolen" })).rejects.toThrow(StoreError);
    await expect(other.loadCheckpoint(task.id)).rejects.toThrow("does not hold task");
    await expect(other.waitForCancel(task.id, "", AbortSignal.timeout(2000))).rejects.toThrow(
      "does not hold task",
    );
    await expect(other.gitlabToken(task.id)).rejects.toThrow("does not hold task");
    await expect(other.listReposForUser(userId)).rejects.toThrow("needs a task");
    await expect(mine.getUser(strangerId)).rejects.toThrow("only about its task's requester");
    expect(await other.heartbeat(task.id, "", 1000)).toEqual({
      owned: false,
      cancelRequested: false,
    });

    // Finished, it is still the runner's to write the last events of.
    await mine.updateTask(task.id, { status: "completed" });
    await mine.appendEvent(task.id, "task.log", { message: "done" });

    // Taken over by another runner, it is not.
    await db.store.updateTask(task.id, { status: "queued" });
    expect((await other.claimNextTask("", 60_000))!.id).toBe(task.id);
    await expect(mine.updateTask(task.id, { title: "late" })).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("notifies a remote runner of a live cancellation and replays it on reconnect", async () => {
    const store = remote();
    const task = await claim(store);
    const signal = AbortSignal.timeout(3000);
    const waiting = store.waitForCancel(task.id, "", signal);
    await db.store.requestCancel(task.id);
    expect(await waiting).toBe(true);
    expect(await store.waitForCancel(task.id, "", signal)).toBe(true);
  });

  it("ends the long poll when the run stops, even during a retry", async () => {
    const controller = new AbortController();
    const store = remote({
      fetch: async () => {
        controller.abort();
        throw new Error("connection dropped");
      },
    });
    expect(await store.waitForCancel(randomUUID(), "", controller.signal)).toBe(false);
  });

  it("tells a runner that its task is being cancelled, or is gone", async () => {
    const store = remote();
    const task = await claim(store);
    await db.store.requestCancel(task.id);
    expect(await store.heartbeat(task.id, "", 60_000)).toEqual({
      owned: true,
      cancelRequested: true,
    });
    // What a service that restarted with an empty database answers.
    const lost = randomUUID();
    expect(await store.heartbeat(lost, "", 60_000)).toMatchObject({ owned: false });
    await expect(store.appendEvent(lost, "task.log", {})).rejects.toThrow("restarted and lost it");
  });

  it("recognises a task claimed before the service restarted on a lasting database", async () => {
    const store = remote();
    const task = await claim(store);
    const again = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      runners: {
        auth: createSecretRunnerAuth(SECRET),
        migrations: () => Promise.resolve([]),
      },
    });
    try {
      await again.listen({ host: "127.0.0.1", port: 0 });
      const { workerId } = (store as unknown as { options: RemoteStoreOptions }).options;
      const after = remote({
        workerId,
        url: `http://127.0.0.1:${(again.server.address() as AddressInfo).port}`,
      });
      expect((await after.updateTask(task.id, { title: "carried on" })).title).toBe("carried on");
    } finally {
      await again.close();
    }
  });

  it("says what is wrong when the service cannot be used", async () => {
    expect(await remote().hello()).toEqual({
      protocol: RUNNER_PROTOCOL,
      migrations: await appliedMigrations(db.pool),
    });
    await expect(remote({ token: () => Promise.resolve("wrong") }).hello()).rejects.toThrow(
      "AF_RUNNER_TOKEN must be the same",
    );
    await expect(remote({ url: "http://127.0.0.1:1" }).hello()).rejects.toThrow("AF_STORE_URL");
    const page = () => Promise.resolve(new Response("<html>Sign in</html>", { status: 200 }));
    await expect(remote({ fetch: page }).hello()).rejects.toThrow("not as the service does");

    const plain = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    try {
      await plain.listen({ host: "127.0.0.1", port: 0 });
      const off = `http://127.0.0.1:${(plain.server.address() as AddressInfo).port}`;
      await expect(remote({ url: off }).hello()).rejects.toThrow("AF_RUNNER_API=true");
    } finally {
      await plain.close();
    }
  });

  it("shows the runners to people, and whose task each is on only to them", async () => {
    const store = remote();
    const task = await claim(store);
    await db.store.runnerStarted("run-1", task.id);
    await db.store.runnerStarted("run-2", task.id);
    await db.store.runnerStarted("run-3", task.id);
    await db.pool.query(
      "UPDATE runners SET started_at = now() - interval '1 h' WHERE id = 'run-3'",
    );

    const tokenOf = async (id: string) => {
      const value = generateToken();
      await db.store.createApiToken({ userId: id, name: "test", tokenHash: hashToken(value) });
      return value;
    };
    const list = async (id: string) => {
      const { runners, ...rest } = await createClient({
        baseUrl: url,
        token: await tokenOf(id),
      }).listRunners();
      return { ...rest, runners: new Map(runners.map((runner) => [runner.id, runner])) };
    };
    const reports = (usage: MachineUsage, stored: RemoteStore, id: string) =>
      startReporter({
        id,
        store: stored,
        usage: () => usage,
        task: () => task.id,
        log: quiet,
        everyMs: 60_000,
      });
    const usage = { cpus: 2, cpuPercent: 40, memUsedMb: 900, memLimitMb: 4096 };
    const reporter = reports(usage, store, "run-1");
    const waitFor = async (check: () => Promise<boolean>) => {
      while (!(await check())) await new Promise((resolve) => setTimeout(resolve, 10));
    };
    await waitFor(async () => (await list(userId)).runners.get("run-1")?.state === "running");

    await store.appendEvent(task.id, "agent.tool", { tool: "old", summary: "from before" });
    await store.appendEvent(task.id, "step.started", { step: "implement" });
    expect((await list(userId)).runners.get("run-1")!.task).toMatchObject({
      step: "implement",
      tool: null,
    });
    await store.appendEvent(task.id, "agent.tool", { tool: "bash", summary: "npm\n test" });
    await store.appendEvent(task.id, "agent.tool", { tool: "bash", phase: "finished" });
    const mine = await list(userId);
    expect(mine).toMatchObject({ max: 4, queued: 0, service: { cpus: 1 } });
    expect(mine.runners.get("run-1")).toMatchObject({
      task: {
        id: task.id,
        title: "something",
        status: "running",
        step: "implement",
        tool: "bash npm test",
      },
      othersTask: false,
      ...usage,
    });
    expect(mine.runners.get("run-2")).toMatchObject({ state: "starting", cpus: null });
    expect(mine.runners.get("run-3")).toMatchObject({ state: "missing" });
    expect((await list(strangerId)).runners.get("run-1")).toMatchObject({
      task: null,
      othersTask: true,
      memUsedMb: 900,
    });

    usage.memUsedMb = 300;
    usage.cpuPercent = 10;
    await reporter.stop();
    expect((await list(userId)).runners.get("run-1")).toMatchObject({
      state: "ended",
      memUsedMb: 300,
      memPeakMb: 900,
      cpuPeakPercent: 40,
    });

    // Its page: every report it made, and the task, only to those who may see it.
    const detail = async (id: string, runner: string) =>
      createClient({ baseUrl: url, token: await tokenOf(id) }).getRunner(runner);
    const page = await detail(userId, "run-1");
    expect(page.runner).toMatchObject({ id: "run-1", state: "ended", cpuPeakPercent: 40 });
    expect(page.samples.map((sample) => [sample.cpuPercent, sample.memUsedMb])).toEqual([
      [40, 900],
      [10, 300],
    ]);
    expect(page.samples.every((sample) => sample.taskId === task.id)).toBe(true);
    expect(page.tasks).toMatchObject([{ id: task.id, title: "something" }]);
    expect(page.logsUrl).toBeNull();
    expect(page.steps).toMatchObject([{ taskId: task.id, step: "implement" }]);
    const theirs = await detail(strangerId, "run-1");
    expect(theirs.tasks).toEqual([]);
    expect(theirs.samples.every((sample) => sample.taskId === null)).toBe(true);
    expect(theirs.runner).toMatchObject({ task: null, othersTask: true });
    await expect(detail(userId, "no-such-runner")).rejects.toMatchObject({ status: 404 });

    // A runner may not say it works on a task it does not hold.
    const other = reports(usage, remote(), "run-4");
    await other.stop();
    expect((await list(userId)).runners.get("run-4")).toMatchObject({
      task: null,
      othersTask: false,
    });

    // Every runner there has been, a page at a time, each once.
    const history = createClient({ baseUrl: url, token: await tokenOf(userId) });
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const next = await history.runnerHistory({ limit: 2, cursor });
      seen.push(...next.runners.map((runner) => runner.id));
      cursor = next.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(seen.toSorted()).toEqual(["run-1", "run-2", "run-3", "run-4"]);
    expect(seen.at(-1)).toBe("run-3");
    expect(pages).toBe(3);
    // A task's own: those started for it, to those who may see it.
    const ofTask = await history.runnerHistory({ task: task.id });
    expect(ofTask.runners.map((runner) => runner.id).toSorted()).toEqual([
      "run-1",
      "run-2",
      "run-3",
    ]);
    expect(ofTask.nextCursor).toBeNull();
    await expect(
      createClient({ baseUrl: url, token: await tokenOf(strangerId) }).runnerHistory({
        task: task.id,
      }),
    ).rejects.toMatchObject({ status: 404 });

    await db.pool.query("UPDATE runners SET ended_at = NULL, seen_at = now() - interval '2 min'");
    expect((await list(userId)).runners.get("run-1")).toMatchObject({ state: "lost" });
  });

  it("keeps people's tokens out of the runner API", async () => {
    const response = await fetch(`${url}/internal/runner/call`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });
});

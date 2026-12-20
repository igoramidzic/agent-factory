import { spawn } from "node:child_process";
import {
  loadEnv,
  managedWorkspaceRoute as managed,
  type ExecutionClaim,
  type PublicationClaim,
  type RunnerStore,
  type WorkspaceRoute,
} from "@af/core";
import { expect, it, vi } from "vitest";
import { Dispatcher } from "../src/dispatcher";
import { executionWorker } from "../src/execution";
import { RemoteStore } from "../src/remote-store";
import { cloudRunJobLauncher, processLauncher } from "../src/runners";
import { Worker } from "../src/worker";

vi.mock("node:child_process", async (original) => ({
  ...(await original<object>()),
  spawn: vi.fn(),
}));

// Deliberately malformed values from a different version of the protocol.
const unsupported = { target: "device", strategy: "worktree" } as unknown as WorkspaceRoute;
const limits = { max: 1, perUser: 1, workspaceRoutes: [managed] };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

it("filters incompatible work before reservation and uses the same route on retries", async () => {
  const queuedAt = new Date();
  const store = {
    onTaskQueued: async () => async () => {},
    recoverExpired: async () => 0,
    queueSnapshot: vi.fn(async () => ({
      running: 0,
      queued: [
        { id: "other", execution: true, queuedAt, workspaceRoute: unsupported },
        { id: "managed", execution: true, queuedAt, workspaceRoute: managed, retry: true },
      ],
    })),
    reserveRunnerStart: vi.fn(async () => "reservation"),
    finishRunnerStart: vi.fn(),
    grantWarmTask: vi.fn(),
    trimWarmRunners: vi.fn(),
    appendEvent: vi.fn(),
  };
  const launch = vi.fn(async () => "job");
  const dispatcher = new Dispatcher({
    store,
    launch,
    maxRunners: 1,
    perUser: 1,
    maxAttempts: 2,
    startGraceMs: 1000,
    log,
  });
  await dispatcher.start();
  try {
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(store.queueSnapshot).toHaveBeenCalledWith(200, [managed]);
    expect(store.reserveRunnerStart).toHaveBeenCalledExactlyOnceWith("managed", 1, 61000, 1, [
      managed,
    ]);
    expect(launch).toHaveBeenCalledWith(managed);
    expect(store.appendEvent).not.toHaveBeenCalled();
  } finally {
    await dispatcher.stop();
  }
});

it("refuses an incompatible launcher before obtaining credentials or starting a process", async () => {
  const token = vi.fn();
  const launch = cloudRunJobLauncher({
    job: "job",
    apiUrl: "https://run.example",
    token,
    fetch: vi.fn(),
  });
  await expect(launch(unsupported)).rejects.toThrow(/workspace route/i);
  await expect(processLauncher(vi.fn())(unsupported)).rejects.toThrow(/workspace route/i);
  expect(token).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it("retains the route and request ID on remote retries, rejecting mismatched responses", async () => {
  const claim = { id: "a", execution: { taskId: "a", workspaceRoute: managed } };
  const requests: string[] = [];
  let result: unknown = claim;
  const remote = new RemoteStore({
    url: "https://runner.example",
    workerId: "worker",
    retryMs: [1],
    token: async () => "fixture",
    fetch: async (_url, init) => {
      if (typeof init?.body !== "string") throw new Error("Expected a JSON claim request.");
      requests.push(init.body);
      if (requests.length === 1) return new Response("", { status: 503 });
      return Response.json({ result });
    },
  });
  const take = () => remote.claimWork("worker", 30000, limits);
  expect(await take()).toEqual(claim);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
  expect(JSON.parse(requests[0]!)).toMatchObject({ args: { limits } });
  for (result of [
    { ...claim, id: "different" },
    { ...claim, publication: { action: { taskId: "a" } } },
    { id: "a", publication: { action: { taskId: "a" }, workspaceRoute: unsupported } },
  ])
    await expect(take()).rejects.toThrow(/workspace claim/i);
  result = claim;
  await expect(
    remote.claimWork("worker", 30000, { ...limits, workspaceRoutes: [] }),
  ).rejects.toThrow(/workspace claim/i);
  // A worker with no private provider can still accept a background task.
  result = { id: "public" };
  expect(await remote.claimWork("worker", 30000, { ...limits, workspaceRoutes: [] })).toEqual(
    result,
  );
});

it("never falls back to a public pipeline on a local claim with a mismatched identity", async () => {
  const claimWork = vi.fn(async () => ({ id: "outer", execution: { taskId: "other" } }));
  const run = vi.fn();
  const worker = new Worker({
    workerId: "worker",
    concurrency: 1,
    leaseMs: 30000,
    maxAttempts: 2,
    execution: { limits, run },
    run,
    log,
    store: {
      claimWork,
      onTaskQueued: async () => async () => {},
      recoverExpired: async () => 0,
    } as unknown as RunnerStore,
  });
  await worker.start();
  await worker.stop();
  expect(claimWork).toHaveBeenCalledWith("worker", 30000, limits);
  expect(run).not.toHaveBeenCalled();
});

it.each(["docker", "cloud-run", "process"])(
  "advertises only isolated providers and checks routes before any %s operation",
  async (id) => {
    const personal = vi.fn();
    const sandboxes = { id, create: vi.fn(), cleanup: vi.fn() };
    const worker = executionWorker(loadEnv({}), {} as RunnerStore, "runner", sandboxes, personal);
    const signal = new AbortController().signal;
    try {
      expect(worker.limits.workspaceRoutes).toEqual(id === "process" ? [] : [managed]);
      const routes =
        id === "process" ? [undefined, managed] : [unsupported, { ...managed, path: "/" }];
      for (const workspaceRoute of routes) {
        await expect(
          worker.run({ taskId: "task", workspaceRoute } as ExecutionClaim, signal),
        ).rejects.toThrow(/workspace unavailable/i);
        await expect(
          worker.publish(
            { action: { taskId: "task" }, workspaceRoute } as PublicationClaim,
            signal,
          ),
        ).rejects.toThrow(/workspace unavailable/i);
      }
      expect(personal).not.toHaveBeenCalled();
      expect(sandboxes.create).not.toHaveBeenCalled();
    } finally {
      await worker.close();
    }
  },
);

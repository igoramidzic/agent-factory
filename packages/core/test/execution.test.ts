import * as services from "../src/pipeline/test-services";
import { InMemoryStore, LocalSandboxProvider } from "../src/testing";
import { setupExplanation } from "../src/api-contract";
import { planVerification } from "../src/pipeline/verify";
import { runPrivateSetup } from "../src/pipeline/private-setup";
import type { Repo } from "../src/domain";
import type { ScmProvider } from "../src/ports/scm";
import { it, expect, vi } from "vitest";
import { commandSchema, type ExecutionResult } from "../src/api-contract";
import { commandLog, PreparedWorkspaces, executeCommand } from "../src/pipeline/execution";
import type { ExecutionUpdate, ExecutionClaim } from "../src/ports/execution";
import type { Sandbox } from "../src/ports/sandbox";

it("accepts one bounded command at a relative repository directory", () => {
  const op = { command: "pnpm run build", cwd: "apps/api", timeoutSeconds: 30 };
  expect(commandSchema.parse(op)).toEqual(op);
  for (const cwd of ["../", "/", ".git", "a//b", "a/../b", "$HOME"])
    expect(commandSchema.safeParse({ ...op, cwd }).success).toBe(false);
  for (const command of ["", "test\nexit", "x".repeat(2049)])
    expect(commandSchema.safeParse({ ...op, command }).success).toBe(false);
  for (const timeoutSeconds of [0, 601])
    expect(commandSchema.safeParse({ ...op, timeoutSeconds }).success).toBe(false);
});
it("redacts across chunks, batches output, preserves a middle failure and the tail within hard limits", async () => {
  const summary: ExecutionResult = {
    stdout: "",
    stderr: "",
    warm: false,
    exitCode: 1,
    durationMs: 4,
    timing: {},
    truncated: false,
  };
  const updates: ExecutionUpdate[] = [];
  const log = commandLog(
    async (msg) => {
      updates.push(msg);
    },
    summary,
    Date.now(),
  );
  const bytes = Buffer.from("✔ ok\napi_key=highly");
  log.push("stderr", bytes.subarray(0, 2));
  log.push("stderr", bytes.subarray(2));
  log.push("stderr", Buffer.from("sensitive\n" + "x".repeat(4300) + "\nError: podman secret\n"));
  const success = Buffer.from("PASS routine check\n".repeat(8000));
  log.push("stdout", success);
  log.push("stdout", Buffer.from("AssertionError: actual 42 expected 43\n"));
  log.push("stdout", success);
  log.push("stdout", Buffer.from("15999 passed, 1 failed"));
  await log.close();
  expect(updates.length).toBe(32);
  expect(JSON.stringify([updates, summary])).not.toMatch(/highly|sensitive|podman/);
  expect(summary.stderr).toContain("✔ ok\n[redacted]\n[long line omitted]");
  expect(summary.stdout).toContain("AssertionError");
  expect(summary.stdout).toContain("15999 passed");
  expect(summary.stdout.length).toBeLessThanOrEqual(8192);
  expect(summary.truncated).toBe(true);
});
it("evicts idle workspaces, hands them out once and destroys overflow", async () => {
  vi.useFakeTimers();
  try {
    const cache = new PreparedWorkspaces(1, 1000);
    const destroy = vi.fn(async () => {});
    const box = { destroy } as unknown as Sandbox;
    await cache.put("one", box);
    await cache.put("two", box);
    expect(cache.take("one")).toBeUndefined();
    expect(cache.take("two")).toBe(box);
    expect(cache.take("two")).toBeUndefined();
    await cache.put("three", box);
    await vi.advanceTimersByTimeAsync(1000);
    expect(cache.take("three")).toBeUndefined();
    await new PreparedWorkspaces(0, 1).put("none", box);
    expect(destroy).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("never replays a warm check after service startup, including a revoked mirror policy", async () => {
  const sha = "a".repeat(40);
  const detect = vi.spyOn(services, "detectTestServices").mockResolvedValue(["redis"]);
  const launch = vi.fn(async () => ({ REDIS_URL: "redis://127.0.0.1:6379" }));
  const exec = vi.fn(async (cmd: string) => ({
    stdout: cmd.startsWith("realpath") ? "/workspace" : sha,
    stderr: "",
    exitCode: 0,
    timedOut: false,
  }));
  const provider = {
    id: "docker",
    cleanup: async () => 0,
    create: async (): Promise<Sandbox> => ({
      id: "test",
      workdir: "/workspace",
      exec,
      startServices: launch,
      freeze: async () => {},
      destroy: async () => {},
      readFile: vi.fn(),
      writeFile: vi.fn(),
    }),
  };
  const scm = { getCloneAccess: async () => ({ snapshot: async () => new Uint8Array() }) };
  const store = new InMemoryStore();
  const repo = store.addRepo(store.addTla("DEV", "Dev"), "app", "app", {
    setup: [],
    scmProvider: "git",
  });
  const cache = new PreparedWorkspaces(2, 60000);
  const events: string[] = [];
  let revoked = false;
  async function run(saved = false) {
    events.length = 0;
    return executeCommand(
      {
        image: "test",
        setupTimeoutMs: 30000,
        cache,
        automaticServices: true,
        authorize: async () => ({ scm: scm as unknown as ScmProvider, scope: "private" }),
        sandboxes: provider,
        mirror: async () =>
          revoked ? undefined : { key: "approved", timeoutMs: 1, prepare: vi.fn() },
      },
      {
        operation: { command: "npm test", cwd: ".", timeoutSeconds: 5 },
        id: "execution",
        taskId: "task",
        lease: "lease",
        toolCallId: "check",
        requesterId: "owner",
        repo,
        revision: { sha, provider: "git", ref: "main" },
        environment: saved
          ? {
              id: "saved",
              version: 1,
              profile: "auto",
              name: "Saved",
              repositories: [{ tla: "DEV", repo: "app" }],
            }
          : undefined,
      },
      async (event) => {
        events.push(event.phase);
      },
      new AbortController().signal,
    );
  }
  try {
    expect((await run(true)).exitCode).toBe(0);
    expect(detect).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ exitCode: 0, services: ["redis"] });
    launch.mockImplementationOnce(async () => {
      revoked = true;
      return { REDIS_URL: "redis://127.0.0.1:6379" };
    });
    expect(await run()).toMatchObject({ warm: true, failure: "setup", exitCode: null });
    expect(events).toEqual(["reused", "services"]);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(2);
  } finally {
    detect.mockRestore();
    await cache.close();
  }
});

it.each([
  [137, true],
  [137, undefined],
  [9, true],
  [9, undefined],
] as const)(
  "only forwards confirmed memory kills for exit %i (%s)",
  async (exitCode, oomKilled) => {
    const sha = "a".repeat(40);
    const exec = vi.fn(async (command: string) => ({
      stdout: command.startsWith("realpath") ? "/workspace" : sha,
      stderr: "",
      timedOut: false,
      exitCode: command === "pnpm test" ? exitCode : 0,
      oomKilled,
    }));
    const box = { workdir: "/workspace", exec, freeze: async () => {}, destroy: async () => {} };
    const scm = { getCloneAccess: async () => ({ snapshot: async () => new Uint8Array() }) };
    const store = new InMemoryStore();
    const repo = store.addRepo(store.addTla("DEV", "Dev"), "app", "app", { setup: [] });
    const result = await executeCommand(
      {
        image: "test",
        setupTimeoutMs: 30000,
        cache: new PreparedWorkspaces(0, 0),
        authorize: async () => ({ scm: scm as unknown as ScmProvider, scope: "private" }),
        sandboxes: {
          id: "docker",
          cleanup: async () => 0,
          create: async () => box as unknown as Sandbox,
        },
      },
      {
        operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 5 },
        repo,
        id: "command",
        taskId: "task",
        requesterId: "owner",
        lease: "lease",
        toolCallId: "check",
        revision: { sha, provider: "git", ref: "main" },
      },
      async () => {},
      new AbortController().signal,
    );
    if (exitCode === 9 && !oomKilled) {
      expect(result.exitCode).toBe(9);
      expect(result.failure).toBeUndefined();
    } else expect(result).toMatchObject({ failure: "uncertain", exitCode: null, durationMs: null });
    expect(result.oomKilled).toBe(oomKilled);
    expect(exec.mock.calls.filter(([cmd]) => cmd === "pnpm test")).toHaveLength(1);
  },
);

it("runs the catalog pnpm install frozen and offline before launching a private check", async () => {
  const sha = "a".repeat(40);
  const exec = vi.fn(async (cmd: string) => ({
    stdout: cmd.startsWith("realpath") ? "/workspace" : sha,
    stderr: "",
    exitCode: 0,
    timedOut: false,
  }));
  const box = { workdir: "/workspace", exec, freeze: async () => {}, destroy: async () => {} };
  const scm = { getCloneAccess: async () => ({ snapshot: async () => new Uint8Array() }) };
  const result = await executeCommand(
    {
      image: "test",
      setupTimeoutMs: 30000,
      cache: new PreparedWorkspaces(0, 0),
      authorize: async () => ({ scm: scm as unknown as ScmProvider, scope: "private" }),
      sandboxes: {
        id: "docker",
        cleanup: async () => 0,
        create: async () => box as unknown as Sandbox,
      },
    },
    {
      operation: { command: "pnpm test", cwd: ".", timeoutSeconds: 5 },
      repo: { setup: ["pnpm install --frozen-lockfile --ignore-scripts"] },
      revision: { sha },
    } as ExecutionClaim,
    async () => {},
    new AbortController().signal,
  );
  expect(result.exitCode).toBe(0);
  expect(exec.mock.calls.map(([cmd]) => cmd).filter((cmd) => cmd.startsWith("pnpm"))).toEqual([
    "pnpm install --frozen-lockfile --ignore-scripts --offline",
    "pnpm test",
  ]);
});

it("uses a private pnpm plan for detection and base overrides without changing background tools", async () => {
  const box = await new LocalSandboxProvider().create();
  const repo = {} as Repo;
  try {
    await box.writeFile("package.json", '{"scripts":{"test":"vitest"}}');
    await box.writeFile("pnpm-lock.yaml", "");
    await box.writeFile(".nvmrc", "24");
    const install = "pnpm install --frozen-lockfile --ignore-scripts --offline";
    expect(await planVerification(box, repo, "private")).toMatchObject({
      setup: [install],
      verify: ["pnpm run test"],
    });
    expect((await planVerification(box, repo)).setup.join(" ")).toContain("corepack enable");
    await box.writeFile(
      ".agent-factory.yml",
      "setup: [pnpm install --frozen-lockfile --ignore-scripts]",
    );
    const plan = await planVerification(box, repo, "private");
    expect(plan.source).toBe("repo-file");
    expect((await planVerification(box, { ...repo, setup: [] }, "private")).setup).toEqual([]);
    const exec = vi
      .spyOn(box, "exec")
      .mockResolvedValue({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
    const progress = vi.fn();
    const mirror = {
      key: "approved",
      timeoutMs: 60000,
      prepare: vi.fn(async () => "ready" as const),
    };
    await runPrivateSetup(box, plan.setup, 900000, progress, Infinity, mirror);
    expect(progress.mock.calls).toEqual([
      [1, 60000, 2],
      [2, 900000, 2],
    ]);
    expect(mirror.prepare).toHaveBeenCalledWith(box, 60000);
    exec.mockClear();
    const compound = "pnpm install && echo ok";
    await runPrivateSetup(box, [...plan.setup, compound, "npm ci"], 1234);
    expect(exec.mock.calls.map(([cmd]) => cmd)).toEqual([install, compound, "npm ci"]);
    exec.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "", timedOut: true });
    expect(await runPrivateSetup(box, ["a", "b"], 22)).toEqual({ reason: "timeout" });
    expect(exec).toHaveBeenCalledTimes(4);
    expect(await runPrivateSetup(box, ["c"], 20, undefined, 0)).toEqual({ reason: "timeout" });
    expect(exec).toHaveBeenCalledTimes(4);
  } finally {
    await box.destroy();
  }
});
it.each([
  [
    "ERR_PNPM_NO_OFFLINE_META: Failed to resolve @scope/pkg in package mirror /private/path",
    "metadata",
    "@scope/pkg",
  ],
  [
    "ERR_PNPM_NO_OFFLINE_TARBALL\nFailed to fetch tarball for vitest@5.1.2 from https://secret...",
    "package",
    "vitest",
  ],
  [
    "ERR_PNPM_NO_OFFLINE_META: Failed to resolve secret-token in package mirror /private",
    "metadata",
    undefined,
  ],
  [
    "ERR_PNPM_NO_OFFLINE_META: Failed to resolve unknown in package mirror /private",
    "metadata",
    undefined,
  ],
  ["unexpected private stderr", "failed", undefined],
])("keeps only a validated lockfile identifier from %s", async (stderr, reason, dependency) => {
  const box = {
    exec: async () => ({ exitCode: 1, stderr, stdout: "", timedOut: false }),
    readFile: async () => Buffer.from("  '@scope/pkg@1':\n  vitest@5.1.2:\n  secret-token@1:"),
  } as unknown as Sandbox;
  const failure = await runPrivateSetup(box, ["pnpm install"], 1000);
  expect(failure).toEqual({ reason, dependency });
  expect(setupExplanation(failure)).not.toMatch(/private|secret|unknown/);
});

import { it, expect, vi } from "vitest";
import { commandSchema, type ExecutionResult } from "../src/api-contract";
import { commandLog, PreparedWorkspaces } from "../src/pipeline/execution";
import type { ExecutionUpdate } from "../src/ports/execution";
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

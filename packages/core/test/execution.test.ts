import { it, expect } from "vitest";
import { commandSchema, type ExecutionResult } from "../src/api-contract";
import { commandLog, sanitizeExecutionText } from "../src/pipeline/execution";
import type { ExecutionUpdate } from "../src/ports/execution";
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

it("hides container runtime messages but not files named after them", () => {
  const files = "Dockerfile\ndocker-compose.yml\ndocker\npodman.md\nREADME.md";
  expect(sanitizeExecutionText(files)).toBe(files);
  for (const line of [
    "docker: Error response from daemon",
    "Error: podman secret",
    "runc create failed: private",
    "Error: OCI runtime error: private",
  ])
    expect(sanitizeExecutionText(line + " ".repeat(10))).toBe("[redacted]");
});

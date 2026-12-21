import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as core from "@af/core";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, vi, type TestContext } from "vitest";

// Boot the real entry point without reading local settings or exiting Vitest.
async function prepareRunner(
  { onTestFinished }: TestContext,
  overrides: Record<string, string> = {},
) {
  const db = await createTestDatabase();
  onTestFinished(() => db.cleanup());
  const dir = await mkdtemp(join(tmpdir(), "af-runner-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const env = core.loadEnv({
    DATABASE_URL: db.databaseUrl,
    AF_DATA_DIR: dir,
    AF_RUNNER_ID: "test-runner",
    AF_WORKER_MODE: "once",
    AF_MODEL_PROVIDER: "google",
    GOOGLE_GENERATIVE_AI_API_KEY: "test-only",
    AF_SANDBOX_PROVIDER: "process",
    LOG_LEVEL: "silent",
    ...overrides,
  });
  const exit = vi.fn((code: number) => {
    if (code !== 0) throw new Error(`exit ${code}`);
  });
  vi.doMock("@af/core", () => ({ ...core, loadDotEnv: () => {}, loadEnv: () => env }));
  vi.doMock("node:process", () => ({
    default: { pid: process.pid, on: vi.fn(), exit },
  }));
  onTestFinished(() => {
    vi.doUnmock("@af/core");
    vi.doUnmock("node:process");
    vi.resetModules();
  });
  return { db, exit };
}

describe.skipIf(!hasTestDatabase)("single-task runner startup", () => {
  it("exits before registering when required migrations are missing", async (context) => {
    const { db } = await prepareRunner(context);
    await db.pool.query("DELETE FROM schema_migrations");

    await expect(import("../src/main")).rejects.toThrow("exit 1");
    expect(await db.store.getRunner("test-runner")).toBeNull();
  });

  it("starts a one-shot process job for GitLab drafts with command execution off", async (context) => {
    const { exit } = await prepareRunner(context, {
      AF_GITLAB_DRAFTS_ONLY: "true",
      AF_GITLAB_SIGNIN: "true",
      AF_CONVERSATION_EDITS: "true",
    });
    await import("../src/main");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 5000 });
  });

  it("accepts a newer schema and reports shutdown when the queue is empty", async (context) => {
    const { db, exit } = await prepareRunner(context);
    await db.pool.query("INSERT INTO schema_migrations (version) VALUES ('9999_future')");

    await import("../src/main");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0), { timeout: 5000 });
    const runner = await db.store.getRunner("test-runner");
    expect(runner?.taskId).toBeNull();
    expect(runner?.endedAt).toBeInstanceOf(Date);
  });
});

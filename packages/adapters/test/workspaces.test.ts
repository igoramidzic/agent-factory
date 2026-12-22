import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHAT_LABEL,
  TASK_LABEL,
  ChatWorkspaces,
  content,
  loadEnv,
  type ExecutionClaim,
  type ExecutionUpdate,
  type SandboxProvider,
} from "@af/core";
import { createGitFixture } from "@af/core/testing";
import { it, expect, vi } from "vitest";
import { createSandboxProvider, createScmRegistry } from "../src";

async function setup(
  options: { sandboxes?: SandboxProvider; warn?: (m: string) => void; max?: number } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "chat-boxes-"));
  const git = await createGitFixture({ value: "original\n", ".gitignore": "cache\n" });
  const env = loadEnv({ AF_PROFILE: "local", AF_DATA_DIR: dir, AF_SANDBOX_PROVIDER: "process" });
  const sandboxes = options.sandboxes ?? createSandboxProvider(env);
  const workspaces = new ChatWorkspaces({
    sandboxes,
    ...(options.warn && { warn: options.warn }),
    owner: randomUUID(),
    image: "test",
    max: options.max ?? 1,
    startRetryMs: 1,
    setupTimeoutMs: 5000,
    idleMs: 60000,
  });
  const scm = createScmRegistry(env).get("git");
  const claim: ExecutionClaim = {
    id: randomUUID(),
    lease: randomUUID(),
    taskId: randomUUID(),
    requesterId: randomUUID(),
    toolCallId: "run",
    repo: {
      id: randomUUID(),
      name: "demo",
      slug: git.path,
      tlaId: randomUUID(),
      tlaKey: "DEV",
      scmProvider: "git",
      aliases: [],
      description: "",
      readOnly: false,
      setup: ["echo ready > cache", "echo failed && exit 1"],
    },
    revision: { provider: "git", ref: "main", sha: (await scm.getBranchHead(git.path, "main"))! },
    operation: { command: "cat value", cwd: ".", timeoutSeconds: 10 },
    capture: true,
  };
  const run = (
    command: string,
    extra: Partial<ExecutionClaim> = {},
    send: (update: ExecutionUpdate) => Promise<void> = async () => {},
  ) =>
    workspaces.run(
      { ...claim, operation: { ...claim.operation, command }, ...extra },
      async () => ({ scm }),
      send,
      new AbortController().signal,
    );
  return {
    run,
    claim,
    workspaces,
    cleanup: async () => {
      await workspaces.close();
      await git.cleanup();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

it("preserves the saved copy when a shell command makes it binary, and still saves other edits", async ({
  onTestFinished,
}) => {
  const { run, claim, cleanup } = await setup();
  onTestFinished(cleanup);
  const draft = content(claim.revision, randomUUID(), [
    { path: "value", before: "original\n", after: "last good", mode: "100644" },
  ]);
  const saved = await run("printf '\\0' > value && echo added > extra", {
    draft,
    draftRevision: draft.id,
    digest: draft.digest,
  });
  expect(saved.result.stderr).toContain("exited with 1");
  expect(saved.result.changes).toEqual({ saved: 2, unsaved: ["value"] });
  expect(saved.draft?.files).toMatchObject([
    { path: "extra", after: "added\n" },
    { path: "value", after: "last good" },
  ]);
});
it("reports failed capture and drops an unreadable checkout", async ({ onTestFinished }) => {
  const { run, cleanup, workspaces } = await setup();
  onTestFinished(cleanup);
  const { result } = await run("mv .git .git-moved");
  expect(result).toMatchObject({ exitCode: 0, changes: { saved: 0, incomplete: true } });
  expect(workspaces.size).toBe(0);
});
it("discards a checkout after an uncertain exit or a lost lease during reuse", async ({
  onTestFinished,
}) => {
  const { run, cleanup, workspaces } = await setup();
  onTestFinished(cleanup);
  expect((await run("cat cache")).result.stdout).toBe("ready\n");
  expect(
    (
      await run("cat cache", {}, async (event) => {
        if (event.phase === "reused") throw Error("lost");
      })
    ).result.failure,
  ).toBe("infrastructure");
  expect(workspaces.size).toBe(0);
  expect((await run("exit 137")).result.failure).toBe("uncertain");
  expect(workspaces.size).toBe(0);
});
it("logs why a command failed, without secrets, and stays quiet when one is stopped", async ({
  onTestFinished,
}) => {
  const warn = vi.fn<(message: string) => void>();
  const sandboxes: SandboxProvider = {
    id: "broken",
    create: () => Promise.reject(new Error("sandbox run failed: no capacity\ntoken=abc123")),
    cleanup: () => Promise.resolve(0),
  };
  const { run, claim, workspaces, cleanup } = await setup({ sandboxes, warn });
  onTestFinished(cleanup);
  expect((await run("cat value")).result.failure).toBe("infrastructure");
  // Two retries and the outcome.
  expect(warn).toHaveBeenCalledTimes(3);
  const message = warn.mock.calls.at(-1)![0];
  expect(message).toContain(claim.id);
  expect(message).toContain("infrastructure");
  expect(message).toContain("no capacity");
  expect(message).not.toContain("abc123");
  const stopped = await workspaces.run(
    claim,
    () => Promise.reject(new Error("stopped")),
    async () => {},
    AbortSignal.abort(),
  );
  expect(stopped.result.failure).toBe("cancelled");
  expect(warn).toHaveBeenCalledTimes(3);
});
it("starts a box again after a failed start, making room first", async ({ onTestFinished }) => {
  const env = loadEnv({ AF_PROFILE: "local", AF_SANDBOX_PROVIDER: "process" });
  const real = createSandboxProvider(env);
  let failing = 0;
  const sandboxes: SandboxProvider = {
    id: "flaky",
    create: (spec) =>
      failing-- > 0 ? Promise.reject(new Error("sandbox run failed")) : real.create(spec),
    cleanup: (...args) => real.cleanup(...args),
  };
  const warn = vi.fn<(message: string) => void>();
  const { run, workspaces, cleanup } = await setup({ sandboxes, warn, max: 2 });
  onTestFinished(cleanup);
  await run("true", { taskId: randomUUID() });
  expect(workspaces.size).toBe(1);
  failing = 1;
  expect((await run("cat value")).result).toMatchObject({ exitCode: 0, stdout: "original\n" });
  // The idle chat's box shared the memory the new one needed. Its draft is in the database.
  expect(workspaces.size).toBe(1);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0]![0]).toContain("sandbox run failed");
  await workspaces.close();
  failing = 9;
  expect((await run("cat value")).result).toMatchObject({
    failure: "infrastructure",
    boxFailure: "create",
  });
  expect(failing).toBe(6);
});
it("evicts idle workspaces and resets the base after comparisons", async ({ onTestFinished }) => {
  const { run, cleanup, workspaces } = await setup();
  onTestFinished(cleanup);
  const a = await run("echo local > value");
  expect(a.draft?.files[0]?.after).toBe("local\n");
  const b = await run("cat value && echo base > value", { baseline: true, capture: undefined });
  expect(b.result).toMatchObject({ warm: true, stdout: "original\n", stderr: "" });
  expect((await run("cat value")).result.stdout).toBe("original\n");
  expect((await run("cat value", { taskId: randomUUID() })).result.warm).toBe(false);
  expect(workspaces.size).toBe(1);
  expect((await run("cat value")).result.warm).toBe(false);
});
it("never sweeps a live neighbor's workspace at startup", async () => {
  const cleanup = vi.fn<SandboxProvider["cleanup"]>(async (_, check) => {
    let n = 0;
    for (const owner of ["other", "self", ""])
      if (await check!({ [CHAT_LABEL]: owner, [TASK_LABEL]: "gone" }, 90000)) n++;
    return n;
  });
  const workspaces = new ChatWorkspaces({
    sandboxes: {
      id: "fake",
      create: async () => {
        throw Error();
      },
      cleanup,
    },
    owner: "self",
    image: "test",
    max: 1,
    setupTimeoutMs: 5000,
    idleMs: 60000,
  });
  expect(await workspaces.sweep(true)).toBe(1);
  expect(await workspaces.sweep()).toBe(1);
});

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHAT_LABEL,
  TASK_LABEL,
  ChatWorkspaces,
  type ChatWorkspaceOptions,
  content,
  loadEnv,
  type ExecutionClaim,
  type ExecutionUpdate,
  type RepositoryCheckout,
  RepositoryError,
  type SandboxProvider,
} from "@af/core";
import { createGitFixture } from "@af/core/testing";
import { describe, it, expect, vi } from "vitest";
import { createSandboxProvider, createScmRegistry } from "../src";

// Most of these run git and shell commands for real, which is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

async function setup(
  options: {
    sandboxes?: SandboxProvider;
    warn?: (m: string) => void;
    log?: ChatWorkspaceOptions["log"];
    network?: ChatWorkspaceOptions["network"];
    max?: number;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "chat-boxes-"));
  const git = await createGitFixture({ value: "original\n", ".gitignore": "cache\n" });
  const env = loadEnv({ AF_PROFILE: "local", AF_DATA_DIR: dir, AF_SANDBOX_PROVIDER: "process" });
  const sandboxes = options.sandboxes ?? createSandboxProvider(env);
  const workspaces = new ChatWorkspaces({
    sandboxes,
    ...(options.warn && { warn: options.warn }),
    ...(options.log && { log: options.log }),
    ...(options.network && { network: options.network }),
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
    revision: { provider: "git", ref: "main", sha: git.head },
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
      async () => ({ scm: () => scm }),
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
  expect(saved.drafts).toMatchObject([{ repository: claim.repo.id }]);
  expect(saved.drafts[0]?.draft.files).toMatchObject([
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
it("tells a silent code host from withdrawn access before a command starts", async ({
  onTestFinished,
}) => {
  const { claim, workspaces, cleanup } = await setup({ warn: () => {} });
  onTestFinished(cleanup);
  const fail = async (error: Error) =>
    (
      await workspaces.run(
        claim,
        () => Promise.reject(error),
        async () => {},
        new AbortController().signal,
      )
    ).result;
  expect(await fail(new RepositoryError("unreachable"))).toMatchObject({
    failure: "infrastructure",
    boxFailure: "unreachable",
    exitCode: null,
  });
  const denied = await fail(new RepositoryError("unavailable"));
  expect(denied.failure).toBe("access");
  expect(denied.boxFailure).toBeUndefined();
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
  expect(a.drafts[0]?.draft.files[0]?.after).toBe("local\n");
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

it("logs how each box started and each command ended, without the command or a token", async ({
  onTestFinished,
}) => {
  const dir = await mkdtemp(join(tmpdir(), "chat-boxes-"));
  const real = createSandboxProvider(
    loadEnv({ AF_PROFILE: "local", AF_DATA_DIR: dir, AF_SANDBOX_PROVIDER: "process" }),
  );
  let tries = 0;
  const token = "glpat-" + "a".repeat(20);
  const sandboxes: SandboxProvider = {
    id: "test",
    cleanup: async () => 0,
    create: async (spec) => {
      const failed = ++tries === 1;
      spec.onStep?.({ step: "start", ms: 5, exitCode: failed ? 1 : 0, output: "using " + token });
      if (failed) throw new Error("no memory\nused " + token);
      return real.create(spec);
    },
  };
  const log = vi.fn();
  const { run, claim, cleanup } = await setup({ sandboxes, log });
  onTestFinished(async () => {
    await cleanup();
    await rm(dir, { recursive: true, force: true });
  });
  await run("echo private-words");
  await run("exit 3");
  const ids = { chat: claim.taskId, command: claim.id };
  expect(log.mock.calls).toMatchObject([
    [
      "warn",
      { ...ids, attempt: 1, steps: [{ step: "start", exitCode: 1 }] },
      "Chat box did not start",
    ],
    ["info", { ...ids, attempt: 2, steps: [{ step: "start", exitCode: 0 }] }, "Chat box started"],
    ["warn", { ...ids, step: 2, exitCode: 1, network: true }, "Chat box setup failed"],
    ["info", { ...ids, exitCode: 0, reusedBox: false }, "Chat command finished"],
    ["info", { ...ids, exitCode: 3, reusedBox: true }, "Chat command finished"],
  ]);
  const written = JSON.stringify(log.mock.calls);
  expect(written).toContain("no memory");
  expect(written).not.toContain(token);
  expect(written).not.toContain("private-words");
});

/** The process provider, posing as one whose boxes have no network. */
async function offlineSetup() {
  const dir = await mkdtemp(join(tmpdir(), "chat-boxes-"));
  const real = createSandboxProvider(
    loadEnv({ AF_PROFILE: "local", AF_DATA_DIR: dir, AF_SANDBOX_PROVIDER: "process" }),
  );
  const log = vi.fn();
  const workspace = await setup({ sandboxes: { ...real, offline: true }, log });
  return {
    ...workspace,
    log,
    cleanup: async () => {
      await workspace.cleanup();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

it("logs a failed setup step, and tells the agent when the box has no network", async ({
  onTestFinished,
}) => {
  const { run, claim, log, cleanup } = await offlineSetup();
  onTestFinished(cleanup);
  const first = await run("cat value");
  expect(first.result.exitCode).toBe(0);
  expect(first.result.stderr).toContain("[workspace setup] echo failed && exit 1 exited with 1");
  expect(first.result.stderr.match(/no network access/g)).toHaveLength(1);
  // Said once: the chat keeps the first command's output.
  expect((await run("exit 3")).result.stderr).not.toContain("no network access");

  const ids = { chat: claim.taskId, command: claim.id };
  expect(log.mock.calls.slice(0, 2)).toMatchObject([
    ["info", { ...ids, network: false }, "Chat box started"],
    [
      "warn",
      { ...ids, step: 2, steps: 2, exitCode: 1, timedOut: false, network: false },
      "Chat box setup failed",
    ],
  ]);
  expect(JSON.stringify(log.mock.calls)).not.toContain("echo failed");
});

it("explains a missing network with the first command that fails, after a clean setup", async ({
  onTestFinished,
}) => {
  const { run, claim, log, cleanup } = await offlineSetup();
  onTestFinished(cleanup);
  const repo = { ...claim.repo, setup: ["true"] };
  expect((await run("cat value", { repo })).result.stderr).toBe("");
  const failed = await run("printf broken >&2; exit 4", { repo });
  expect(failed.result).toMatchObject({ exitCode: 4 });
  expect(failed.result.stderr).toMatch(/^broken\n\[box\] .*no network access/);
  expect((await run("exit 4", { repo })).result.stderr).toBe("");
  expect(log.mock.calls.map((call) => call[2] as string)).toContain("Chat box setup finished");
});

it("does not blame the network for a failure in a box that has one", async ({ onTestFinished }) => {
  const { run, cleanup } = await setup();
  onTestFinished(cleanup);
  expect((await run("exit 3")).result.stderr).not.toContain("no network access");
});

const failures = (origin: string, count: number) =>
  `for i in $(seq ${count}); do echo "GET ${origin}/pkg-$i.tgz error (Connection reset by peer)" >&2; done`;

it("stops setup once the registry proves unreachable, and keeps later commands from retrying", async ({
  onTestFinished,
}) => {
  const log = vi.fn();
  // The service gets through where the box does not.
  const service = vi.fn(async () => JSON.stringify(["connected"]));
  const network = { targets: { registries: ["https://registry.invalid"] }, service };
  const { run, claim, cleanup } = await setup({ log, network });
  onTestFinished(cleanup);
  // A port that was just closed refuses connections. Without the check this step
  // runs into its 5 s limit.
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
  await new Promise((resolve) => closed.close(resolve));
  const repo = {
    ...claim.repo,
    setup: [`${failures(origin, 40)}; sleep 60`, "echo never > cache"],
  };
  const first = await run('cat cache; echo "offline=$npm_config_offline"', { repo });
  expect(first.result.stdout).toBe("offline=true\n");
  expect(first.result.stderr).toContain(`[box] This box cannot reach ${origin}`);
  expect(first.result.stderr).not.toContain("timed out");
  expect(first.result.timing.setupMs).toBeLessThan(4500);
  expect(log).toHaveBeenCalledWith(
    "warn",
    expect.objectContaining({ step: 1, timedOut: false, unreachable: origin }),
    "Chat box setup failed",
  );
  expect(first.result.stderr).toMatch(
    /registry\.invalid:443 directly: box (ENOTFOUND|EAI_AGAIN), service connected\n/,
  );
  // What a command printed never decides where the service connects.
  expect(JSON.stringify(service.mock.calls)).not.toContain(new URL(origin).port);
  expect(log).toHaveBeenCalledWith(
    "warn",
    expect.objectContaining({
      chat: claim.taskId,
      results: [expect.objectContaining({ service: "connected" })],
    }),
    "Box and service network compared",
  );
  expect((await run('echo "offline=$npm_config_offline"', { repo })).result.stdout).toBe(
    "offline=true\n",
  );
});

it("lets setup go on when the registry answers, and drops the offline settings once it does", async ({
  onTestFinished,
}) => {
  let answered = 0;
  const server = createServer((_request, response) => {
    answered++;
    response.end();
  });
  const listen = (port: number) =>
    new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const close = () => new Promise((resolve) => server.close(resolve));
  await listen(0);
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const { run, claim, workspaces, cleanup } = await setup();
  onTestFinished(async () => {
    await cleanup();
    await close();
  });
  const show = 'cat cache; echo "offline=$npm_config_offline"';
  const flaky = { ...claim.repo, setup: [`${failures(origin, 40)}; sleep 1; echo ok > cache`] };
  expect((await run(show, { repo: flaky })).result.stdout).toBe("ok\noffline=\n");
  expect(answered).toBeGreaterThan(0);

  // Down during setup, back for the second command.
  await workspaces.release(claim.taskId);
  await close();
  // As npm words it: once, when it gives up.
  const failing = {
    ...claim.repo,
    setup: [`echo "npm error request to ${origin}/x failed, reason: socket hang up" >&2; exit 1`],
  };
  const down = await run(show, { repo: failing });
  expect(down.result.stdout).toBe("offline=true\n");
  expect(down.result.stderr).toContain(`cannot reach ${origin}`);
  await listen(port);
  expect((await run(show, { repo: failing })).result.stdout).toBe("offline=\n");
});

describe("a chat with several repositories", () => {
  async function several() {
    const log = vi.fn();
    const chat = await setup({ log });
    const lib = await createGitFixture({ value: "library\n", ".gitignore": "cache\n" });
    const setupOf = (name: string) => [`echo ${name} > cache; echo ${name} >> "$HOME/setups"`];
    const { claim } = chat;
    const at = (folder: string, repo: Partial<RepositoryCheckout["repo"]>, sha: string) => ({
      folder,
      repo: { ...claim.repo, setup: setupOf(folder), ...repo },
      revision: { ...claim.revision, sha },
    });
    const app: RepositoryCheckout = at("app", {}, claim.revision.sha);
    const other: RepositoryCheckout = at("lib", { id: randomUUID(), slug: lib.path }, lib.head);
    const sent: ExecutionUpdate["phase"][] = [];
    /** Runs a command over the drafts that the last one left, as the chat does. */
    const run = async (command: string, cwd = ".", extra: Partial<ExecutionClaim> = {}) => {
      const checkouts = extra.checkouts ?? [app, other];
      const place = checkouts.find(({ folder }) => cwd.startsWith(folder)) ?? checkouts[0]!;
      const { repo, revision, draft } = place;
      sent.length = 0;
      const ran = await chat.run(
        command,
        {
          operation: { command, cwd, timeoutSeconds: 10 },
          checkouts,
          repo,
          revision,
          ...(draft && { draft, draftRevision: draft.id, digest: draft.digest }),
          ...extra,
        },
        async ({ phase }) => void sent.push(phase),
      );
      for (const { repository, draft } of ran.drafts)
        for (const one of [app, other]) if (one.repo.id === repository) one.draft = draft;
      return ran;
    };
    return {
      ...chat,
      run,
      app,
      other,
      sent,
      log,
      cleanup: async () => {
        await chat.cleanup();
        await lib.cleanup();
      },
    };
  }

  it("has all of them side by side, and saves what a command changed in each apart", async ({
    onTestFinished,
  }) => {
    const { run, app, other, cleanup } = await several();
    onTestFinished(cleanup);
    const first = await run("ls; cat app/value lib/value");
    expect(first.result).toMatchObject({ exitCode: 0, stdout: "app\nlib\noriginal\nlibrary\n" });
    expect(first.drafts).toEqual([]);
    // One change that spans both, made from inside one of them.
    const both = await run(
      "echo new > value && echo more > ../lib/more && echo x > ../stray",
      "app",
    );
    expect(both.result).toMatchObject({ warm: true, changes: { saved: 2, unsaved: [] } });
    expect(both.drafts).toMatchObject([
      { repository: app.repo.id, draft: { files: [{ path: "value", after: "new\n" }] } },
      { repository: other.repo.id, draft: { files: [{ path: "more", after: "more\n" }] } },
    ]);
    // Only what changed since is saved again. The count is of everything the chat holds.
    const one = await run("printf '\\0' > binary; echo again > value", "lib");
    expect(one.result.changes).toEqual({ saved: 3, unsaved: ["lib/binary"] });
    expect(one.drafts.map(({ repository }) => repository)).toEqual([other.repo.id]);
  });

  it("is built again from the drafts of all of them", async ({ onTestFinished }) => {
    const { run, workspaces, claim, cleanup } = await several();
    onTestFinished(cleanup);
    await run("echo new > app/value; echo new > lib/value");
    await workspaces.release(claim.taskId);
    const again = await run("cat app/value lib/value");
    expect(again.result).toMatchObject({ warm: false, stdout: "new\nnew\n" });
    expect(again.drafts).toEqual([]);
  });

  it("installs what a repository needs before the first command that works in it", async ({
    onTestFinished,
  }) => {
    const { run, sent, cleanup } = await several();
    onTestFinished(cleanup);
    const setups = async () => (await run('cat "$HOME/setups" 2>/dev/null')).result.stdout;
    // Looking around needs nothing installed.
    await run("ls lib");
    expect(sent).not.toContain("setup");
    expect(await setups()).toBe("");
    // Its setup sees the commit, not the draft that is already there.
    await run("to=lib; echo changed > $to/value");
    const inLib = await run("cat value cache", "lib");
    expect(inLib.result.stdout).toBe("changed\nlib\n");
    expect(sent).toContain("setup");
    expect(inLib.drafts).toEqual([]);
    expect(await setups()).toBe("lib\n");
    await run("cd app && cat cache");
    await run("cat cache ../app/cache", "lib");
    expect(await setups()).toBe("lib\napp\n");
  });

  it("takes back what a discarded draft had changed, in that repository alone", async ({
    onTestFinished,
  }) => {
    const { run, app, other, cleanup } = await several();
    onTestFinished(cleanup);
    await run("echo new > app/value; echo new > lib/value; echo extra > lib/extra");
    delete other.draft;
    const after = await run("cat app/value lib/value; ls lib");
    expect(after.result).toMatchObject({ warm: true, stdout: "new\nlibrary\ncache\nvalue\n" });
    expect(after.drafts).toEqual([]);
    expect(app.draft).toBeDefined();
  });

  it("says whose setup failed, and still sets up the others", async ({ onTestFinished }) => {
    const { run, app, log, cleanup } = await several();
    onTestFinished(cleanup);
    app.repo.setup = ["echo no registry && exit 3", "echo never > cache"];
    const { result } = await run("(cd app && ls cache); cd lib && cat cache");
    expect(result.stdout).toBe("lib\n");
    expect(result.stderr).toContain(
      "[workspace setup] app: echo no registry && exit 3 exited with 3\nno registry",
    );
    expect(log).toHaveBeenCalledWith(
      "warn",
      expect.objectContaining({ step: 1, steps: 3, exitCode: 3 }),
      "Chat box setup failed",
    );
  });

  it("compares with the commits of all of them, and brings the drafts back", async ({
    onTestFinished,
  }) => {
    const { run, app, other, cleanup } = await several();
    onTestFinished(cleanup);
    await run("echo new > app/value; echo new > lib/value; echo extra > lib/extra");
    const bare = [app, other].map(({ draft: _, ...one }) => one);
    const base = await run("cat app/value lib/value; ls lib; echo left > app/left", ".", {
      baseline: true,
      capture: undefined,
      checkouts: bare,
    });
    expect(base.result).toMatchObject({ warm: true, stdout: "original\nlibrary\ncache\nvalue\n" });
    expect((await run("cat app/value lib/value; ls app lib/extra")).result.stdout).toBe(
      "new\nnew\nlib/extra\n\napp:\ncache\nvalue\n",
    );
  });

  it("follows the list of the chat's repositories without starting over", async ({
    onTestFinished,
  }) => {
    const { run, app, other, cleanup } = await several();
    onTestFinished(cleanup);
    await run("cat cache", "app");
    const moved = { ...other, folder: "library" };
    const renamed = await run("ls; cat app/cache library/value", ".", { checkouts: [app, moved] });
    expect(renamed.result.stdout).toBe("app\nlibrary\napp\nlibrary\n");
    // One that the chat gave up is gone, and the rest stays as it was.
    const alone = await run("ls", ".", { checkouts: [app] });
    expect(alone.result.stdout).toBe("app\n");
  });

  it("never lets one command read another folder's checkout as its own", async ({
    onTestFinished,
  }) => {
    const { run, app, other, workspaces, cleanup } = await several();
    onTestFinished(cleanup);
    const same = [app, { ...other, folder: "app" }];
    expect((await run("true", ".", { checkouts: same })).result.failure).toBe("infrastructure");
    const rootless = [app, { ...other, folder: "" }];
    expect((await run("true", ".", { checkouts: rootless })).result.failure).toBe("infrastructure");
    expect((await run("true", "..")).result.failure).toBeDefined();
    expect(workspaces.size).toBe(0);
  });
});

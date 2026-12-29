import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { createSandboxProvider } from "@af/adapters";
import { createClient, listAllEvents } from "@af/client/browser";
import {
  type ChatAccess,
  type DraftContent,
  type ExecutionClaim,
  type ExecutionResult,
  type ExecutionStore,
  type ExecutionUpdate,
  type RepositorySnapshot,
  ChatWorkspaces,
  chatCapabilities,
  loadEnv,
  RepositoryError,
} from "@af/core";
import { createGitFixture, readFromFixture, ScriptedModel, promptOf } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, beforeEach, describe, it, expect, vi, onTestFinished } from "vitest";
import { buildApp } from "../src/app";
import { createLocalAuth } from "../src/auth";
import { abandonedChatOwner, startChatWork, type ChatWorkOptions } from "../src/chat-work";
import * as github from "@af/scm-git";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.skipIf(!hasTestDatabase)(
  "runs chat commands, restores captured edits, and pushes only the approved draft to a fixture",
  async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store, pool } = db;
    const dir = await mkdtemp(join(tmpdir(), "af-chat-service-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const fixture = await createGitFixture({ "value.txt": "one\n", ".gitignore": "cache/\n" });
    onTestFinished(() => fixture.cleanup());
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_DATA_DIR: dir,
      AF_SANDBOX_PROVIDER: "process",
      AF_DEPLOYMENT_ENV: "dev",
      AF_CHAT_SHELL: "true",
      AF_SCM_GIT_AUTHOR_NAME: "Test",
      AF_SCM_GIT_AUTHOR_EMAIL: "test@example.test",
    });
    const email = "user@example.test";
    await syncCatalog(
      pool,
      {
        version: 1,
        defaults: { scmProvider: "git" },
        users: [{ name: "User", email, admin: true, scm: {} }],
        tlas: [
          {
            key: "DEV",
            name: "Dev",
            description: "",
            submission: "members",
            members: [email],
            repos: [
              {
                name: "app",
                slug: fixture.path,
                aliases: [],
                description: "",
                readOnly: false,
                setup: ["mkdir cache && echo setup > cache/marker"],
              },
            ],
          },
        ],
      },
      { scmProvider: "git" },
    );
    const repositories = conversationRepositories(store, env);
    const app = await buildApp({
      store,
      auth: createLocalAuth(store, { email, displayName: "User" }),
      chat: chatCapabilities(env),
      privateRepositories: repositories,
    });
    onTestFinished(() => app.close());
    const client = createClient({ baseUrl: await app.listen({ host: "127.0.0.1", port: 0 }) });
    const warn = vi.fn();
    const workspaces = new ChatWorkspaces({
      sandboxes: createSandboxProvider(env),
      owner: randomUUID(),
      max: 1,
      idleMs: 60000,
      image: "test",
      setupTimeoutMs: 5000,
    });
    const work = await startChatWork({ env, store, workspaces, warn, pollMs: 100 });
    onTestFinished(() => work.stop());
    const run = (command: string) => ({
      tool: "run_command",
      input: { command, cwd: ".", timeoutSeconds: 10 },
    });
    const model = new ScriptedModel((_, r) => {
      if (r.system.startsWith("Classify user intent"))
        return [[{ text: "EDIT" }], [{ text: "Updated." }]];
      const prompt = promptOf(r);
      if (prompt.includes("Edit again"))
        return [
          [
            {
              tool: "edit_files",
              input: {
                edits: [
                  { path: "value.txt", action: "replace", old_text: "two", new_text: "three" },
                ],
              },
            },
          ],
          [{ text: "Edited." }],
        ];
      if (prompt.includes("Read back")) return [[run("cat value.txt")], [{ text: "Checked." }]];
      return [
        [run("echo two > value.txt && echo warm >> cache/marker")],
        [run("cat cache/marker value.txt")],
        [{ text: "Changed." }],
      ];
    });
    const stop = await startConversations(store, model, env, warn, { repositories });
    onTestFinished(stop);
    const { id, workflow } = await client.createTask({
      repo: "app",
      prompt: "Update the file",
      baseBranch: "main",
    });
    expect(workflow).toBe("conversation");
    const wait = async () =>
      vi.waitFor(async () => expect((await client.getTask(id)).status).toBe("completed"), {
        timeout: 8000,
      });
    await wait();
    const snapshot = async () => client.taskChanges(id);
    const first = await snapshot();
    expect(first.files[0]?.diff).toContain("+two");
    expect(first.draft?.current).toBeTruthy();
    expect(first.draft?.checks[0]?.result).toMatchObject({
      warm: true,
      stdout: "setup\nwarm\ntwo\n",
      exitCode: 0,
    });
    expect(workspaces.size).toBe(1);
    await workspaces.release(id);
    await client.sendMessage(id, { text: "Read back", requestId: randomUUID() });
    await wait();
    expect((await snapshot()).draft?.checks[0]?.result).toMatchObject({
      warm: false,
      stdout: "two\n",
    });
    await workspaces.release(id);
    await client.sendMessage(id, { text: "Edit again", requestId: randomUUID() });
    await wait();
    const changed = await snapshot();
    expect(changed.files[0]?.diff).toContain("+three");
    expect(workspaces.size).toBe(0);
    const branch = "test/approved";
    await client.publication(id, {
      action: "prepare",
      requestId: randomUUID(),
      branch,
      revision: changed.draft!.current!.id,
      message: "Update value",
    });
    const ready = await vi.waitFor(
      async () => {
        const a = (await snapshot()).draft?.publication;
        expect(a?.phase, a?.issue).toBe("ready");
        return a!;
      },
      { timeout: 5000 },
    );
    expect(ready.evidence).toMatchObject({
      policy: "host-ci-v1",
      review: "skipped",
      checks: [],
      chatChecks: [],
    });
    expect(await readFromFixture(fixture, branch, "value.txt")).toBeNull();
    const confirm = {
      action: "confirm" as const,
      requestId: randomUUID(),
      id: ready.id,
      approval: ready.approval!,
    };
    await client.publication(id, confirm);
    await client.publication(id, confirm);
    await vi.waitFor(
      async () => expect((await snapshot()).draft?.published?.phase).toBe("published"),
      { timeout: 8000 },
    );
    expect(await readFromFixture(fixture, branch, "value.txt")).toBe("three");
    expect(await readFromFixture(fixture, "main", "value.txt")).toBe("one");
    expect(
      (await listAllEvents(client, id)).filter(
        (e) => e.type === "execution" && e.payload.phase === "requested",
      ),
    ).toHaveLength(4);
    expect(warn).not.toHaveBeenCalled();
    expect(workspaces.size).toBe(0);
  },
  30000,
);

it("only treats a locally verifiable, exited process as an abandoned workspace owner", () => {
  expect(abandonedChatOwner(hostname() + "-" + process.pid)).toBe(false);
  expect(abandonedChatOwner("other-host-999999")).toBe(false);
  expect(abandonedChatOwner(hostname() + "-unknown")).toBe(false);
  expect(abandonedChatOwner(hostname() + "-99999999")).toBe(true);
});

/** A command, or whatever `fields` make of it, that waits in the queue. */
function claimed(
  provider: ExecutionClaim["revision"]["provider"],
  fields?: Partial<ExecutionClaim>,
): ExecutionClaim {
  return {
    taskId: randomUUID(),
    id: randomUUID(),
    requesterId: randomUUID(),
    lease: randomUUID(),
    toolCallId: "call",
    revision: { sha: "a".repeat(40), ref: "main", provider },
    repo: {
      id: randomUUID(),
      tlaId: randomUUID(),
      name: "app",
      tlaKey: "DEV",
      description: "",
      readOnly: false,
      scmProvider: provider,
      aliases: [],
      slug: "org/app",
      sandboxImage: "test",
    },
    operation: { command: "npm test", cwd: ".", timeoutSeconds: 90 },
    ...fields,
  };
}

/** Starts the service with this work in its queue, and keeps what it reports about it. */
async function serve(
  claim: ExecutionClaim,
  options: Partial<Omit<ChatWorkOptions, "store">> & {
    claimWork?: ExecutionStore["claimWork"];
    answer?: (change: ExecutionUpdate) => Awaited<ReturnType<ExecutionStore["executionUpdate"]>>;
  } = {},
) {
  const { claimWork, answer, ...rest } = options;
  const recorded: ExecutionUpdate[] = [];
  const warn = vi.fn<(message: string) => void>();
  const service = await startChatWork({
    env: loadEnv({ AF_PROFILE: "local" }),
    warn,
    ...rest,
    store: {
      onTaskQueued: async () => async () => {},
      claimWork:
        claimWork ??
        vi
          .fn<ExecutionStore["claimWork"]>(async () => null)
          .mockResolvedValueOnce({ id: claim.taskId, execution: claim }),
      executionUpdate: async (taskId, _worker, lease, change) => {
        expect([taskId, lease]).toEqual([claim.taskId, claim.lease]);
        recorded.push(change);
        return answer?.(change) ?? "ok";
      },
      publicationUpdate: async () => false,
    },
  });
  onTestFinished(() => service.stop());
  return { recorded, warn };
}

const finished = (result: object) => ({ phase: "finish", result });
const printed = (stdout: string): ExecutionResult => ({
  exitCode: null,
  durationMs: null,
  warm: false,
  truncated: false,
  timing: {},
  stdout,
  stderr: "",
});

/** Stands in for the boxes: `run` is the whole life of a command in one. */
function boxes(run: ChatWorkspaces["run"]) {
  const release = vi.fn(async () => {});
  const workspaces = { run, release, close: async () => {} } as unknown as ChatWorkspaces;
  return { workspaces, release };
}

/** A command that prints something and then goes on until it is stopped. */
const longCommand: ChatWorkspaces["run"] = async (_claim, authorize, _send, signal) => {
  await authorize();
  await new Promise((resolve) => signal.addEventListener("abort", resolve));
  return { result: printed("private output"), drafts: [] };
};

it.each([
  ["gitlab", "cloud", { failure: "access" }],
  ["github", "cloud", { failure: "access" }],
  ["github", "local", { failure: "infrastructure", boxFailure: "unreachable" }],
] as const)(
  "refuses a queued %s edit in the %s profile when the repository cannot be checked",
  async (provider, profile, outcome) => {
    vi.spyOn(github, "openGitHubRepository").mockRejectedValue(new RepositoryError("unreachable"));
    const claim = claimed(provider, {
      edit: { edits: [{ action: "replace", path: "file", old_text: "a", new_text: "b" }] },
    });
    const personalToken = vi.fn(async () => null);
    const { recorded, warn } = await serve(claim, {
      env: loadEnv({
        AF_PROFILE: profile,
        AF_GITLAB_SIGNIN: "true",
        GITLAB_TOKEN: "unused-service-token",
      }),
      personalToken,
    });
    await vi.waitFor(() =>
      expect(recorded.at(-1)).toMatchObject(finished({ ...outcome, stdout: "", stderr: "" })),
    );
    expect(recorded.map((update) => update.phase)).toEqual(["checkout", "finish"]);
    if (provider === "gitlab") expect(personalToken).toHaveBeenCalledWith(claim.requesterId);
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(`^Chat edit ${claim.id} failed \\(access\\): `)],
    ]);
  },
);

it("says so when a command reaches a process that has no boxes", async () => {
  const claim = claimed("git");
  const { recorded, warn } = await serve(claim);
  await vi.waitFor(() =>
    expect(recorded.at(-1)).toMatchObject(finished({ failure: "infrastructure" })),
  );
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(claim.id));
});

it("asks again when the queue could not be read", async () => {
  const claim = claimed("git");
  const claimWork = vi
    .fn<ExecutionStore["claimWork"]>(async () => null)
    .mockRejectedValueOnce(new Error("connection reset"))
    .mockResolvedValueOnce({ id: claim.taskId, execution: claim });
  const { recorded, warn } = await serve(claim, { claimWork, pollMs: 10 });
  await vi.waitFor(() => expect(recorded.at(-1)?.phase).toBe("finish"));
  expect(warn.mock.calls[0]).toEqual(["Could not claim chat work: connection reset"]);
});

describe("while a command runs", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  });

  it("stops it and withholds its output once its person may no longer read the repository", async () => {
    const claim = claimed("github");
    const open = vi
      .spyOn(github, "openGitHubRepository")
      .mockResolvedValueOnce({ revision: claim.revision } as RepositorySnapshot)
      .mockRejectedValue(new RepositoryError("unavailable"));
    const { recorded } = await serve(claim, boxes(longCommand));
    await vi.advanceTimersByTimeAsync(14_000);
    expect(open).toHaveBeenCalledTimes(1);
    expect(recorded.every(({ phase }) => phase === "heartbeat")).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(recorded.at(-1)).toMatchObject(finished({ failure: "access", stdout: "", stderr: "" }));
  });

  it("stops it as soon as another service has taken the chat over", async () => {
    const claim = claimed("github");
    vi.spyOn(github, "openGitHubRepository").mockResolvedValue({
      revision: claim.revision,
    } as RepositorySnapshot);
    const { recorded } = await serve(claim, { ...boxes(longCommand), answer: () => "lost" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(recorded).toMatchObject([{ phase: "heartbeat" }, finished({ failure: "cancelled" })]);
  });
});

describe("a command in a chat with several repositories", () => {
  /** `images`: what each repository names, if anything. Every one is a Node project. */
  function several(...images: (string | undefined)[]) {
    const checkouts = images.map((sandboxImage, i) => {
      const { repo, revision } = claimed("github");
      const name = "part" + i;
      return {
        folder: name,
        repo: { ...repo, name, slug: "org/" + name, sandboxImage },
        revision: { ...revision, sha: String(i).repeat(40) },
      };
    });
    const opened = vi
      .spyOn(github, "openGitHubRepository")
      .mockImplementation(async (slug, ref) => {
        const { revision } = checkouts.find(({ repo }) => repo.slug === slug)!;
        expect(ref).toBe(revision.sha);
        const entries = [{ path: "package.json", id: "a".repeat(40), mode: "100644" }];
        return {
          revision,
          tree: async () => ({ entries, truncated: false }),
          blob: async () => Buffer.alloc(0),
        };
      });
    const { repo, revision } = checkouts[0]!;
    return { claim: claimed("github", { repo, revision, checkouts }), opened, checkouts };
  }
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_ENVIRONMENT_NODE_IMAGE: "node",
    AF_ENVIRONMENT_UNIVERSAL_IMAGE: "all",
  });

  it.each([
    ["the one that its projects need", [undefined, undefined], "node"],
    ["the one that a single repository names", [undefined, "own"], "own"],
    ["the one that fits their projects when they name different ones", ["own", "other"], "node"],
  ])("reads every one of them and uses one image: %s", async (_, images, expected) => {
    const { claim, opened, checkouts } = several(...images);
    let access: ChatAccess | undefined;
    const { workspaces } = boxes(async (_claim, authorize) => {
      access = await authorize();
      return { result: { ...printed("ok"), exitCode: 0 }, drafts: [] };
    });
    const { recorded } = await serve(claim, { workspaces, env });
    await vi.waitFor(() => expect(recorded.at(-1)).toMatchObject(finished({ stdout: "ok" })));
    expect(opened.mock.calls.map(([slug]) => slug)).toEqual(checkouts.map(({ repo }) => repo.slug));
    expect(access?.image).toBe(expected);
    expect(access?.scm("github").snapshot).toBeTypeOf("function");
  });

  it("does not start when one of them cannot be read, and names unsaved files by folder", async () => {
    const lost = several(undefined, undefined);
    lost.opened.mockRejectedValue(new RepositoryError("unavailable"));
    const refused = boxes(async (_claim, authorize) => {
      await expect(authorize()).rejects.toThrow();
      return { result: { ...printed(""), failure: "access" }, drafts: [] };
    });
    const { recorded } = await serve(lost.claim, { workspaces: refused.workspaces, env });
    await vi.waitFor(() => expect(recorded.at(-1)).toMatchObject(finished({ failure: "access" })));

    const { claim, checkouts } = several(undefined, undefined);
    const files = [{ path: "a.txt" }];
    checkouts[0] = Object.assign(checkouts[0]!, { draft: { files } });
    const { workspaces } = boxes(async () => ({
      result: { ...printed("ok"), exitCode: 0 },
      drafts: [{ repository: checkouts[1]!.repo.id, draft: { files } as DraftContent }],
    }));
    const unsaved = await serve(claim, {
      workspaces,
      env,
      answer(change) {
        if ("drafts" in change) throw new Error("could not serialize access");
        return "ok";
      },
    });
    const changes = { saved: 1, unsaved: ["part1/a.txt"], incomplete: true };
    await vi.waitFor(() => expect(unsaved.recorded.at(-1)).toMatchObject(finished({ changes })));
  });
});

it("keeps the result of a command whose files cannot be saved, and names them", async () => {
  const claim = claimed("git");
  const { workspaces, release } = boxes(async () => ({
    result: { ...printed("2 passed"), exitCode: 0, actualSha: claim.revision.sha },
    drafts: [
      {
        repository: claim.repo.id,
        draft: { digest: "new", files: [{ path: "a.txt" }, { path: "b.txt" }] } as DraftContent,
      },
    ],
  }));
  const { recorded } = await serve(claim, {
    workspaces,
    answer(change) {
      if ("drafts" in change) throw new Error("could not serialize access");
      return "ok";
    },
  });
  await vi.waitFor(() => expect(release).toHaveBeenCalledWith(claim.taskId));
  expect(recorded.at(-1)).toMatchObject(
    finished({
      exitCode: 0,
      stdout: "2 passed",
      changes: { saved: 0, unsaved: ["a.txt", "b.txt"], incomplete: true },
    }),
  );
});

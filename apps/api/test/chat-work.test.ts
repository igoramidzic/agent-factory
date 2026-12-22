import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { createSandboxProvider } from "@af/adapters";
import { createClient, listAllEvents } from "@af/client/browser";
import {
  type ExecutionClaim,
  type ExecutionUpdate,
  ChatWorkspaces,
  chatCapabilities,
  loadEnv,
  RepositoryError,
} from "@af/core";
import { createGitFixture, readFromFixture, ScriptedModel, promptOf } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { it, expect, vi, onTestFinished } from "vitest";
import { buildApp } from "../src/app";
import { createLocalAuth } from "../src/auth";
import { abandonedChatOwner, startChatWork } from "../src/chat-work";
import * as github from "@af/scm-git";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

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
      storeDraft: store.taskDraft.bind(store),
      submitPublication: store.submitPublication.bind(store),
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
    const model = new ScriptedModel((_, __, r) => {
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
    const stop = await startConversations(store, model, env, warn, repositories);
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

it.each([
  ["gitlab", "cloud", { failure: "access" }],
  ["github", "cloud", { failure: "access" }],
  ["github", "local", { failure: "infrastructure", boxFailure: "unreachable" }],
] as const)(
  "refuses a queued %s edit in the %s profile when the repository cannot be checked",
  async (provider, profile, outcome) => {
    const open = vi
      .spyOn(github, "openGitHubRepository")
      .mockRejectedValue(new RepositoryError("unreachable"));
    onTestFinished(() => open.mockRestore());
    const env = loadEnv({
      AF_PROFILE: profile,
      AF_GITLAB_SIGNIN: "true",
      GITLAB_TOKEN: "unused-service-token",
    });
    const claim: ExecutionClaim = {
      taskId: randomUUID(),
      id: randomUUID(),
      requesterId: randomUUID(),
      lease: randomUUID(),
      toolCallId: "edit",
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
      },
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      edit: { edits: [{ action: "replace", path: "file", old_text: "a", new_text: "b" }] },
    };
    const personalToken = vi.fn(async () => null);
    const recorded: ExecutionUpdate[] = [];
    const warn = vi.fn();
    const stop = vi.fn(async () => {});
    const service = await startChatWork({
      env,
      warn,
      personalToken,
      store: {
        onTaskQueued: async () => stop,
        claimWork: vi
          .fn<() => Promise<{ id: string; execution: ExecutionClaim } | null>>(async () => null)
          .mockResolvedValueOnce({ id: claim.taskId, execution: claim }),
        executionRequester: async () => claim.requesterId,
        executionUpdate: async (taskId, _, lease, change) => {
          expect(taskId).toBe(claim.taskId);
          expect(lease).toBe(claim.lease);
          recorded.push(change);
          return "ok";
        },
        publicationUpdate: async () => false,
      },
    });
    onTestFinished(() => service.stop());
    await vi.waitFor(() =>
      expect(recorded.at(-1)).toMatchObject({
        phase: "finish",
        result: { ...outcome, stdout: "", stderr: "" },
      }),
    );
    expect(recorded.map((update) => update.phase)).toEqual(["checkout", "finish"]);
    if (provider === "gitlab") expect(personalToken).toHaveBeenCalledWith(claim.requesterId);
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(`^Chat edit ${claim.id} failed \\(access\\): `)],
    ]);
  },
);

it("logs a command claimed by a process that cannot run commands", async () => {
  const claim: ExecutionClaim = {
    taskId: randomUUID(),
    id: randomUUID(),
    requesterId: randomUUID(),
    lease: randomUUID(),
    toolCallId: "run",
    revision: { sha: "a".repeat(40), ref: "main", provider: "git" },
    repo: {
      id: randomUUID(),
      tlaId: randomUUID(),
      name: "app",
      tlaKey: "DEV",
      description: "",
      readOnly: false,
      scmProvider: "git",
      aliases: [],
      slug: "org/app",
    },
    operation: { command: "ls", cwd: ".", timeoutSeconds: 10 },
  };
  const recorded: ExecutionUpdate[] = [];
  const warn = vi.fn();
  const service = await startChatWork({
    env: loadEnv({ AF_PROFILE: "local" }),
    warn,
    store: {
      onTaskQueued: async () => async () => {},
      claimWork: vi
        .fn<() => Promise<{ id: string; execution: ExecutionClaim } | null>>(async () => null)
        .mockResolvedValueOnce({ id: claim.taskId, execution: claim }),
      executionRequester: async () => claim.requesterId,
      executionUpdate: async (_taskId, _worker, _lease, change) => {
        recorded.push(change);
        return "ok";
      },
      publicationUpdate: async () => false,
    },
  });
  onTestFinished(() => service.stop());
  await vi.waitFor(() =>
    expect(recorded.at(-1)).toMatchObject({
      phase: "finish",
      result: { failure: "infrastructure" },
    }),
  );
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(claim.id));
});

import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv, MAX_MOVES, parseState, type ExecutionClaim } from "@af/core";
import {
  commitToFixture,
  createGitFixture,
  ScriptedModel,
  type ScriptedTurn,
} from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

const newId = () => crypto.randomUUID();
const app = { tla: "DEV", repo: "app" };
const lib = { tla: "DEV", repo: "lib" };
const docs = { tla: "DEV", repo: "docs" };
const move = (repository: string): ScriptedTurn => [
  { tool: "work_in_repository", input: { repository } },
];
const edit = (from: string, to: string): ScriptedTurn => [
  {
    tool: "edit_files",
    input: { edits: [{ action: "replace", path: "index.ts", old_text: from, new_text: to }] },
  },
];
const check: ScriptedTurn = [
  { tool: "run_command", input: { command: "npm test", cwd: ".", timeoutSeconds: 10 } },
];
const line = { path: "index.ts", startLine: 1, endLine: 1 };

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A chat that works in `app` and holds `lib` and the read-only `docs`. */
async function setup() {
  const db = await createTestDatabase();
  cleanup.push(() => db.cleanup());
  const { store, pool } = db;
  const fixtures = {
    app: await createGitFixture({ "index.ts": "export const app = 1;\n" }),
    lib: await createGitFixture({ "index.ts": "export const lib = 1;\n" }),
    docs: await createGitFixture({ "index.ts": "export const docs = 1;\n" }),
  };
  for (const fixture of Object.values(fixtures)) cleanup.push(() => fixture.cleanup());
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "git" },
      users: [{ name: "owner", email: "owner@example.com", admin: false, scm: {} }],
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          description: "",
          members: ["owner@example.com"],
          submission: "members",
          repos: Object.entries(fixtures).map(([name, fixture]) => ({
            name,
            slug: fixture.path,
            aliases: [],
            description: "",
            readOnly: name === "docs",
          })),
        },
      ],
    },
    { scmProvider: "git" },
  );
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_GITLAB_ENABLED: "false",
    AF_GITHUB_ENABLED: "false",
  });
  const repositories = conversationRepositories(store, env);
  const server = await buildApp({
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: ["git"] },
    privateRepositories: repositories,
    storeDraft: store.taskDraft.bind(store),
    citedDraft: store.citedDraft.bind(store),
    submitPublication: store.submitPublication.bind(store),
    gitlabEnabled: false,
  });
  cleanup.push(() => server.close());
  const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
  const token = generateToken();
  const user = (await store.findUserByEmail("owner@example.com"))!;
  await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "owner" });
  const owner = createClient({ token, baseUrl });

  /** What the model does next, whatever it is asked. The edit check passes on the way. */
  const script: ScriptedTurn[] = [];
  const models = new ScriptedModel((_, __, request) => {
    if (request.system.startsWith("Classify user intent"))
      return [[{ text: "EDIT" }], ...script.splice(0)];
    if (!request.tools.length) return [[{ text: "DENY" }]];
    // An edit is checked first, which starts the rest of the script over.
    const first = script.findIndex((turn) => "tool" in turn[0]! && turn[0].tool === "edit_files");
    return first < 0 || edited ? script.splice(0) : ((edited = true), script.splice(0, first + 1));
  });
  let edited = false;
  const warn = vi.fn();
  const start = () => startConversations(store, models, env, warn, repositories);
  let stop = await start();
  cleanup.push(() => stop());
  /** As another process would find the chat: what the model had in mind is gone. */
  const restart = async () => {
    await stop();
    stop = await start();
  };

  const { id } = await owner.createConversation({
    requestId: newId(),
    prompt: "Look around",
    ...app,
    contextRepos: [lib, docs],
    turn: { intent: "ask" },
  });
  const settled = (status = "completed") =>
    vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe(status), {
      timeout: 8000,
    });
  await settled();

  const say = async (text: string, ...turns: ScriptedTurn[]) => {
    edited = false;
    script.splice(0, script.length, ...turns);
    await owner.sendMessage(id, {
      requestId: newId(),
      text,
      turn: { intent: "edit" },
      scopeVersion: (await owner.getTask(id)).chat?.scopeVersion ?? 0,
    });
  };
  /** Stands in for the box: runs the next edit or command that waits. */
  const run = async (meanwhile?: () => Promise<unknown>): Promise<ExecutionClaim> => {
    const worker = newId();
    const work = await vi.waitFor(
      async () => {
        const claim = (await store.claimWork(worker, 30000, { max: 1, perUser: 1 }))?.execution;
        if (!claim) throw Error("Nothing waits");
        return claim;
      },
      { timeout: 8000 },
    );
    await meanwhile?.();
    const actualSha = work.revision.sha;
    for (const update of [
      { phase: "checkout" } as const,
      { phase: "setup" } as const,
      { phase: "running", actualSha } as const,
      {
        phase: "finish",
        captured: work.proposal?.digest,
        result: {
          durationMs: 1,
          exitCode: 0,
          truncated: false,
          warm: false,
          actualSha,
          timing: {},
          stdout: "",
          stderr: "",
        },
      } as const,
    ])
      expect(await store.executionUpdate(id, worker, work.lease, update)).toBe("ok");
    return work;
  };
  return { store, pool, owner, id, user, models, fixtures, settled, say, run, warn, restart };
}

describe.skipIf(!hasTestDatabase)("a chat with several repositories", () => {
  it("edits each of them in one turn and keeps a draft for each", async () => {
    const { owner, id, models, fixtures, settled, say, run, store, warn } = await setup();
    await say(
      "Raise the number everywhere",
      edit("app = 1", "app = 2"),
      check,
      move("DEV/lib"),
      edit("lib = 1", "lib = 2"),
      [
        { tool: "read_file", input: line },
        { tool: "context_1_read_file", input: line },
      ],
      [{ text: "Raised both.\nAF_SOURCES: index.ts:1 DEV/app//index.ts:1" }],
    );
    const first = await run();
    expect(first.repo.name).toBe("app");
    expect((await run()).draft?.id).toBe(first.proposal!.id);
    const second = await run();
    expect(second.repo.name).toBe("lib");
    expect(second.revision.sha).toBe(fixtures.lib.head);
    await settled();
    expect(warn).not.toHaveBeenCalled();

    // The chat works in the library now and still holds the others.
    const task = await owner.getTask(id);
    expect(task.repo).toBe("lib");
    expect(task.chat?.repositories).toMatchObject([lib, app, docs]);
    expect(task.chat?.scopeVersion).toBe(0);

    const inLib = await owner.taskChanges(id);
    const inApp = await owner.taskChanges(id, app);
    expect(inLib.files[0]?.diff).toContain("+export const lib = 2;");
    expect(inApp.files[0]?.diff).toContain("+export const app = 2;");
    expect(inLib.draft).toMatchObject({ partial: null, headSha: fixtures.lib.head });
    expect(inApp.draft).toMatchObject({
      partial: null,
      headSha: fixtures.app.head,
      checks: [{ current: true, operation: { command: "npm test" } }],
    });
    // What ran in one repository is no evidence for another.
    expect(inLib.draft?.checks).toEqual([]);
    expect(inLib.repositories).toMatchObject([
      { ...lib, working: true, files: 1, additions: 1, deletions: 1 },
      { ...app, working: false, files: 1, additions: 1, deletions: 1 },
      { ...docs, working: false, files: 0 },
    ]);
    expect(inApp.repositories).toEqual(inLib.repositories);
    await expect(owner.taskChanges(id, { tla: "DEV", repo: "other" })).rejects.toMatchObject({
      status: 404,
    });

    // The model kept its own messages across the move, and was told where it is.
    const last = JSON.stringify(models.requests.at(-1)!.messages);
    expect(last).toContain("Raise the number everywhere");
    expect(last).toContain("You now work in");
    expect(last.match(/work_in_repository/g)?.length).toBeGreaterThan(0);
    expect(last).toContain("export const app = 2;");
    const { system } = models.requests.at(-1)!;
    expect(system).toContain('works in one at a time, now "DEV/lib"');
    expect(last.replaceAll("\\", "")).toContain('"access":"writable","draft":["index.ts"]');

    // Lines are cited as drafts of the repository they are in, and stay readable after a move.
    const answer = (await listAllEvents(owner, id)).findLast((e) => e.type === "task.completed")!;
    expect(answer.payload.citations).toMatchObject([
      { path: "index.ts", draftRevision: inLib.draft!.current!.id },
      { path: "index.ts", repository: "DEV/app", draftRevision: inApp.draft!.current!.id },
    ]);
    expect((await owner.taskSource(id, answer.seq, 0)).lines[0]).toContain("lib = 2");
    expect((await owner.taskSource(id, answer.seq, 1)).lines[0]).toContain("app = 2");

    // The next turn goes back without losing either.
    await say("Once more", move("DEV/app"), edit("app = 2", "app = 3"), [{ text: "Done." }]);
    expect((await run()).proposal?.files[0]?.before).toContain("app = 1");
    await settled();
    expect((await owner.getTask(id)).chat?.repositories).toMatchObject([app, lib, docs]);
    expect((await owner.taskChanges(id)).files[0]?.diff).toContain("+export const app = 3;");
    expect((await owner.taskChanges(id, lib)).files[0]?.diff).toContain("+export const lib = 2;");
    expect((await owner.taskSource(id, answer.seq, 0)).lines[0]).toContain("lib = 2");
    expect((await store.getTask(id))?.options.contextRepos?.[0]?.revision.sha).toBe(
      fixtures.lib.head,
    );
  });

  it("goes on from the store after a restart, and tells apart what ran where", async () => {
    const { owner, id, models, settled, say, run, restart } = await setup();
    await say(
      "Raise both",
      edit("app = 1", "app = 2"),
      move("DEV/lib"),
      edit("lib = 1", "lib = 2"),
      [{ text: "Done." }],
    );
    await run();
    await run(restart);
    await settled();
    const last = JSON.stringify(models.requests.at(-1)!.messages).replaceAll("\\", "");
    expect(last).not.toContain("work_in_repository");
    // Only the edit made elsewhere names its repository.
    expect(last.match(/"repository":"DEV\/app","revision"/g)).toHaveLength(1);
    expect(last).not.toContain('"repository":"DEV/lib"');
    expect((await owner.taskChanges(id)).repositories).toMatchObject([
      { ...lib, files: 1 },
      { ...app, files: 1 },
      docs,
    ]);
  });

  it("acts on a draft and publishes it wherever the chat works", async () => {
    const { owner, id, settled, say, run, store } = await setup();
    await say(
      "Raise both",
      edit("app = 1", "app = 2"),
      move("DEV/lib"),
      edit("lib = 1", "lib = 2"),
      [{ text: "Done." }],
    );
    await run();
    await run();
    await settled();
    const saved = (await owner.taskChanges(id, app)).draft!.current!;
    const act = (action: "discard" | "undo", expectedRevision: string) =>
      owner.draftAction(
        id,
        { action, requestId: newId(), expectedRevision, expectedPartial: null },
        app,
      );
    const discarded = await act("discard", saved.id);
    expect(discarded.files).toEqual([]);
    expect((await owner.taskChanges(id)).files).toHaveLength(1);
    const undone = await act("undo", discarded.draft!.current!.id);
    expect(undone.files[0]?.diff).toContain("+export const app = 2;");
    expect((await owner.getTask(id)).repo).toBe("lib");

    const revision = undone.draft!.current!.id;
    const prepared = await owner.publication(
      id,
      {
        action: "prepare",
        requestId: newId(),
        revision,
        branch: "agent-factory/app",
        message: "Raise the number",
      },
      app,
    );
    expect(prepared.draft?.publication).toMatchObject({ phase: "preparing", revision });
    expect((await owner.getTask(id)).repo).toBe("app");
    // The other repository has no publication of its own.
    expect((await owner.taskChanges(id, lib)).draft?.publication).toBeUndefined();
    const { publication } = (await store.claimWork("box", 30000, { max: 1, perUser: 1 }))!;
    expect(publication).toMatchObject({ repo: { name: "app" }, draft: { id: revision } });
    const other = (await owner.taskChanges(id, lib)).draft!.current!.id;
    const ask = {
      requestId: newId(),
      text: "Push the current changes to a new branch.",
      turn: { intent: "edit" as const, publicationRevision: other },
    };
    // One at a time: a publication in progress holds the chat where it is.
    await expect(owner.sendMessage(id, ask)).rejects.toMatchObject({ status: 409 });
    await owner.publication(id, {
      action: "stop",
      id: prepared.draft!.publication!.id,
      requestId: newId(),
    });
    await owner.sendMessage(id, ask);
    expect((await owner.getTask(id)).repo).toBe("lib");
  });

  it("keeps the work where it is when it cannot move", async () => {
    const { owner, id, models, fixtures, pool, settled, say, run } = await setup();
    // A read-only repository is never offered.
    await say("Change the docs", move("DEV/docs"), [{ text: "The docs are read-only." }]);
    await settled();
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain("Invalid arguments");
    expect((await owner.getTask(id)).repo).toBe("app");

    // A question reads the others without moving there.
    await owner.sendMessage(id, {
      requestId: newId(),
      text: "What is there?",
      turn: { intent: "ask" },
    });
    await settled();
    expect(models.requests.at(-1)!.tools).not.toContainEqual({ name: "work_in_repository" });
    expect(models.requests.at(-1)!.system).toContain("needs a turn that allows edits");

    // Edits are saved only on an unmoved branch, before a move as at the end of a turn.
    await say("Raise both", edit("app = 1", "app = 2"), move("DEV/lib"), [{ text: "Stuck." }]);
    await run(() => commitToFixture(fixtures.app, { "new.ts": "export {};\n" }));
    await settled("failed");
    const answers = JSON.stringify(models.requests.at(-1)!.messages);
    expect(answers).toContain("The work could not move there.");
    expect((await owner.getTask(id)).repo).toBe("app");
    const { partial } = (await owner.taskChanges(id)).draft!;
    expect(partial?.files[0]?.diff).toContain("+export const app = 2;");

    // Unfinished work is settled where it is before anything else is.
    await say("Now the library", move("DEV/lib"), [{ text: "Resolve it first." }]);
    await settled();
    expect(models.requests.at(-1)!.tools).not.toContainEqual({ name: "work_in_repository" });
    await owner.draftAction(id, {
      action: "drop",
      requestId: newId(),
      expectedRevision: null,
      expectedPartial: partial!.revision.id,
    });

    // Access that went away since is refused, and the turn goes on.
    await pool.query("UPDATE repos SET read_only=true WHERE name='lib'");
    await say("Raise the library", move("DEV/lib"), [{ text: "Not possible." }]);
    await settled();
    expect(models.requests.at(-1)!.tools).not.toContainEqual({ name: "work_in_repository" });
    expect((await owner.getTask(id)).repo).toBe("app");
  });

  it("limits how often a turn moves, and fences each move by its lease", async () => {
    const { store, owner, id, pool, settled, say } = await setup();
    const there = Array.from({ length: MAX_MOVES + 1 }, (_, i) =>
      move(i % 2 ? "DEV/app" : "DEV/lib"),
    );
    await say("Go back and forth", ...there, [{ text: "Dizzy." }]);
    await settled();
    const tools = (await listAllEvents(owner, id)).flatMap((e) =>
      e.type === "agent.tool" && e.payload.tool === "work_in_repository" ? [e.payload] : [],
    );
    expect(tools.filter((t) => t.phase === "finished" && !t.isError)).toHaveLength(MAX_MOVES);
    expect(tools.at(-1)).toMatchObject({ isError: true, summary: "DEV/lib" });
    expect(parseState((await store.getTask(id))!.state).moves?.count).toBe(MAX_MOVES);

    const target = (await store.getTask(id))!.options.contextRepos![0]!.id;
    const me = "conversation:" + newId();
    expect(await store.moveConversation(id, me, target)).toBeUndefined();
    await pool.query(
      "UPDATE tasks SET status='running',locked_by=$2,lease_expires_at=now()+interval '1 minute',cancel_requested=true WHERE id=$1",
      [id, me],
    );
    expect(await store.moveConversation(id, me, target)).toBeUndefined();
    await pool.query("UPDATE tasks SET cancel_requested=false,state=state-'moves' WHERE id=$1", [
      id,
    ]);
    expect(await store.moveConversation(id, me, newId())).toBeUndefined();
    // An edit that is not there to save refuses the move and changes nothing.
    expect(await store.moveConversation(id, me, target, newId())).toBeUndefined();
    expect((await store.getTask(id))!.repoId).not.toBe(target);
  });

  it("brings a repository back on the commit its draft was made on", async () => {
    const { owner, id, fixtures, store, settled, say, run } = await setup();
    await say("Raise the library", move("DEV/lib"), edit("lib = 1", "lib = 2"), [
      { text: "Done." },
    ]);
    await run();
    await settled();
    await say("Back to the app", move("DEV/app"), [{ text: "Here." }]);
    await settled();
    await owner.setChatRepositories(id, { version: 0, repositories: [app] });
    expect((await owner.taskChanges(id)).repositories).toBeUndefined();
    await commitToFixture(fixtures.lib, { "new.ts": "export {};\n" });
    await owner.setChatRepositories(id, { version: 1, repositories: [app, lib] });
    expect((await store.getTask(id))!.options.contextRepos![0]!.revision.sha).toBe(
      fixtures.lib.head,
    );
    expect((await owner.taskChanges(id, lib)).files[0]?.diff).toContain("+export const lib = 2;");
    await say("Look again", move("DEV/lib"), [{ text: "Still there." }]);
    await settled();
    expect((await owner.taskChanges(id)).files).toHaveLength(1);
  });
});

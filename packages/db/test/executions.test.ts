import { randomUUID } from "node:crypto";
import {
  content,
  type DraftContent,
  type ExecutionClaim,
  type ExecutionResult,
  type ExecutionUpdate,
  initialState,
  parseState,
  type Repo,
  type RepositoryRevision,
  type Task,
  type User,
} from "@af/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PgStore, syncCatalog } from "../src/index";
import { adoptRequest } from "../src/publications";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { claim, config } from "./helpers";

const revision = { provider: "gitlab" as const, ref: "main", sha: "a".repeat(40) };
const operation = { command: "pnpm test", cwd: ".", timeoutSeconds: 60 };
const BOX = "box-1";
const limits = { max: 10, perUser: 10 };

describe.skipIf(!hasTestDatabase)("commands and edits of a turn", () => {
  let db: TestDatabase;
  let store: PgStore;
  let user: User;
  let repo: Repo;
  beforeAll(async () => {
    db = await createTestDatabase();
    store = db.store;
  });
  afterAll(() => db.cleanup());
  beforeEach(async () => {
    // Each case claims what it queues itself.
    await db.pool.query("DELETE FROM tasks");
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    user = (await store.findUserByEmail("ada@example.com"))!;
    repo = (await store.listReposForUser(user.id)).find(({ name }) => name === "ledger")!;
  });

  /** A chat whose running turn may ask for a command. */
  async function turn(options: Partial<Task["options"]> = {}) {
    const task = await store.createTask({
      requesterId: user.id,
      requestId: randomUUID(),
      title: "Tests",
      prompt: "Run the tests",
      repo,
      state: { ...initialState(), baseSha: revision.sha, baseBranch: revision.ref },
      options: { workflow: "conversation", ...options },
    });
    return { task, worker: await claim(store, task) };
  }

  /** A draft that somebody else than the running command saved. */
  const saveDraft = (
    task: Task,
    { id, slug }: Repo,
    base: RepositoryRevision,
    draft: DraftContent,
  ) =>
    db.pool.query(
      `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,1,'edit',$7,$8,now())`,
      [draft.id, task.id, user.id, id, slug, base, draft.digest, JSON.stringify(draft.files)],
    );

  const checkpoint = {
    through: 0,
    startedAt: Date.now(),
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    timing: { firstTokenMs: null, firstReadMs: null, firstAnswerMs: null, modelMs: [], toolMs: [] },
    citations: [],
  };

  async function ask(
    { task, worker }: Awaited<ReturnType<typeof turn>>,
    request: object = {},
    left: object = {},
  ) {
    return store.writeConversation(task.id, worker, {
      kind: "execute",
      headSha: revision.sha,
      slug: repo.slug,
      request: { toolCallId: randomUUID(), operation, revision, ...request },
      checkpoint: { ...checkpoint, ...left },
    });
  }

  /** A command that a process has claimed, and what that process says about it. */
  async function started() {
    const chat = await turn();
    expect(await ask(chat)).toBe(true);
    const work = await store.claimWork(BOX, 60_000, limits);
    const execution = work?.execution as ExecutionClaim;
    expect(execution).toMatchObject({ taskId: chat.task.id, operation, revision });
    return {
      task: chat.task,
      execution,
      say: (update: ExecutionUpdate) =>
        store.executionUpdate(chat.task.id, BOX, execution.lease, update),
    };
  }

  const done = (fields: Partial<ExecutionResult> = {}): ExecutionUpdate => ({
    phase: "finish",
    result: {
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 5,
      truncated: false,
      warm: false,
      timing: {},
      actualSha: revision.sha,
      ...fields,
    },
  });
  const run = { phase: "running", actualSha: revision.sha } as const;
  const output = (batch: number, text: string) =>
    ({ phase: "output", batch, stream: "stdout", text }) as const;

  const executions = async (task: Task) =>
    (await store.listEvents(task.id, 0, 100))
      .filter(({ type }) => type === "execution")
      .map(({ payload }) => payload);
  const result = async (task: Task) =>
    (await store.executionContext(task.id, 1)).receipts.at(-1)?.result;
  const revoke = () =>
    syncCatalog(
      db.pool,
      config({
        tlas: config().tlas.map((tla) => ({ ...tla, members: [], submission: "members" })),
      }),
      { scmProvider: "gitlab" },
    );

  it("queues a command once per call, and only as the turn's repository stands", async () => {
    const chat = await turn();
    await expect(
      ask(chat, { revision: { ...revision, sha: "b".repeat(40) } }),
    ).rejects.toMatchObject({ code: "conflict", message: "Repository access changed." });
    // A comparison needs a command that failed on the draft.
    await expect(ask(chat, { baseline: true })).rejects.toMatchObject({ code: "conflict" });
    // An edit needs the requester's consent and the branch where the turn read it.
    const edit = {
      edits: [{ action: "create", path: "a.ts", old_text: null, new_text: "1\n" }],
    };
    const proposal = content(revision, randomUUID(), [
      { path: "a.ts", before: null, after: "1\n", mode: "100644" },
    ]);
    await expect(ask(chat, { edit }, { proposal })).rejects.toMatchObject({ code: "conflict" });
    expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();

    const toolCallId = randomUUID();
    expect(await ask(chat, { toolCallId })).toBe(true);
    const queued = (await store.getTask(chat.task.id))!;
    expect(queued.status).toBe("queued");
    expect(parseState(queued.state).turn).toBe(1);
  });

  it("takes an edit after the branch moved on, unless the chat pushes to that branch", async () => {
    const edit = {
      edits: [{ action: "create", path: "a.ts", old_text: null, new_text: "1\n" }],
    };
    const proposal = content(revision, randomUUID(), [
      { path: "a.ts", before: null, after: "1\n", mode: "100644" },
    ]);
    const moved = async (own: boolean) => {
      const { task, worker } = await turn();
      if (own)
        await adoptRequest(
          db.pool,
          { id: task.id, requester_id: user.id, state: task.state },
          repo,
          {
            repository: repo.slug,
            target: "main",
            targetHead: revision.sha,
            link: { number: 1, url: "https://host.test/1" },
          },
        );
      return store.writeConversation(task.id, worker, {
        kind: "execute",
        headSha: "b".repeat(40),
        slug: repo.slug,
        request: { toolCallId: randomUUID(), operation, revision, edit } as never,
        checkpoint: { ...checkpoint, editAllowed: true, proposal },
      });
    };
    expect(await moved(false)).toBe(true);
    await expect(moved(true)).rejects.toMatchObject({ code: "conflict" });
  });

  it("knows where the next push goes, once there is a branch for it", async () => {
    const { task } = await turn();
    const published = async () =>
      (await store.workingDraft((await store.getTask(task.id))!)).published;
    expect(await published()).toBeUndefined();
    const link = { number: 1, url: "https://host.test/1" };
    await adoptRequest(db.pool, { id: task.id, requester_id: user.id, state: task.state }, repo, {
      repository: repo.slug,
      target: "main",
      targetHead: revision.sha,
      link,
    });
    expect(await published()).toMatchObject({ branch: revision.ref, target: "main", link });
  });

  it("saves what a command changed after the branch moved on", async () => {
    const chat = await turn();
    expect(await ask(chat, {}, {})).toBe(true);
    await db.pool.query(
      `UPDATE conversation_executions SET checkpoint=jsonb_set(checkpoint,'{headSha}',to_jsonb($2::text)) WHERE task_id=$1`,
      [chat.task.id, "b".repeat(40)],
    );
    const { execution } = (await store.claimWork(BOX, 60_000, limits))!;
    expect(execution).toMatchObject({ capture: true });
    const say = (update: ExecutionUpdate) =>
      store.executionUpdate(chat.task.id, BOX, execution!.lease, update);
    for (const update of [{ phase: "checkout" }, { phase: "setup" }, run] as const)
      expect(await say(update)).toBe("ok");
    const draft = content(revision, randomUUID(), [
      { path: "a.ts", before: null, after: "formatted\n", mode: "100644" },
    ]);
    const changes = { saved: 1, unsaved: [] };
    const drafts = [{ repository: execution!.repo.id, draft }];
    expect(await say({ ...done({ changes }), drafts } as ExecutionUpdate)).toBe("ok");
    expect((await result(chat.task))?.changes).toEqual(changes);
    const working = await store.workingDraft((await store.getTask(chat.task.id))!);
    expect(working.draft?.id).toBe(draft.id);
  });

  it("follows a command from its workspace to its result, and hands the chat back", async () => {
    const { task, say } = await started();
    expect(await say(run)).toBe("lost"); // It has no checkout yet.
    expect(await say({ phase: "checkout" })).toBe("ok");
    expect(await say(output(1, "early"))).toBe("lost");
    expect(await say({ phase: "running", actualSha: "b".repeat(40) })).toBe("lost");
    expect(await say(run)).toBe("ok");
    expect(await say({ phase: "heartbeat" })).toBe("ok");
    expect(await say(output(1, "1 test\n"))).toBe("ok");
    // The process repeats a batch whose answer it did not get.
    expect(await say(output(1, "1 test\n"))).toBe("ok");
    expect(await say(done({ exitCode: null }))).toBe("lost");
    expect(await say(done({ actualSha: "b".repeat(40) }))).toBe("lost");
    expect(await say(done({ exitCode: 1, stdout: "1 failed\n" }))).toBe("ok");
    expect(await say({ phase: "heartbeat" })).toBe("lost");

    expect((await executions(task)).map(({ phase }) => phase).join(" ")).toBe(
      "requested queued provisioning checkout running output completed released",
    );
    expect(await result(task)).toMatchObject({ exitCode: 1, stdout: "1 failed\n" });
    // Its turn goes on where it left off.
    expect(await claim(store, task)).toContain("conversation:");
    expect((await executions(task)).at(-1)).toMatchObject({ phase: "continuing" });
  });

  it("keeps what a stopped command printed, and nothing that it says afterwards", async () => {
    const { task, say } = await started();
    await say({ phase: "checkout" });
    await say(run);
    await say(output(1, "1 test\n"));
    await store.requestCancel(task.id);
    expect(await say({ phase: "heartbeat" })).toBe("cancelled");
    expect((await store.getTask(task.id))!.status).toBe("running");
    expect(await say(done({ stdout: "all passed" }))).toBe("cancelled");
    expect((await store.getTask(task.id))!.status).toBe("cancelled");
    expect(await executions(task)).toContainEqual(expect.objectContaining({ phase: "cancelled" }));
    expect(await result(task)).toMatchObject({
      failure: "cancelled",
      exitCode: null,
      stdout: "1 test\n",
      truncated: true,
    });
  });

  it("does not run a command for someone who lost the repository", async () => {
    const chat = await turn();
    await ask(chat);
    await revoke();
    expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();
    expect(await result(chat.task)).toMatchObject({ failure: "access", exitCode: null });
    expect((await store.getTask(chat.task.id))!.status).toBe("queued");
  });

  it("gives no result to someone who lost the repository while it ran", async () => {
    const { task, say } = await started();
    await say({ phase: "checkout" });
    await say(run);
    await revoke();
    expect(await say(output(1, "private"))).toBe("access");
    expect(await say(done({ stdout: "private" }))).toBe("ok");
    expect(await result(task)).toMatchObject({ failure: "access", stdout: "" });
  });

  it("does not run a command on another draft than the one it was asked for", async () => {
    const chat = await turn();
    await ask(chat);
    const files = [{ path: "a.ts", before: null, after: "1\n", mode: "100644" as const }];
    const draft = content(revision, randomUUID(), files);
    await saveDraft(chat.task, repo, revision, draft);
    expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();
    expect(await result(chat.task)).toMatchObject({ failure: "restore" });
  });

  describe("in a chat with several repositories", () => {
    const sha = "c".repeat(40);
    /** A running turn in `ledger`, with `api` beside it, and what its commands name. */
    async function beside() {
      const api = (await store.listReposForUser(user.id)).find(({ name }) => name === "api")!;
      const revisionThere = { ...revision, sha };
      const source = {
        id: api.id,
        tlaId: api.tlaId,
        tla: api.tlaKey,
        repo: api.name,
        slug: api.slug,
        revision: revisionThere,
      };
      const chat = await turn({ contextRepos: [source] });
      const repositories = [
        { id: api.id, folder: "api" },
        { id: repo.id, folder: "ledger" },
      ];
      const place = { repository: repo.id, folder: "", repositories };
      const read = async () => store.workingDraft((await store.getTask(chat.task.id))!);
      return { chat, api, revisionThere, place, read };
    }
    const file = (after: string, path = "a.ts") => ({
      path,
      before: null,
      after,
      mode: "100644" as const,
    });
    /** Claims what waits and goes on until its command runs. */
    async function running(chat: Awaited<ReturnType<typeof turn>>) {
      const { execution } = (await store.claimWork(BOX, 60_000, limits))!;
      const say = (update: object) =>
        store.executionUpdate(chat.task.id, BOX, execution!.lease, update as ExecutionUpdate);
      for (const phase of ["checkout", "setup"]) expect(await say({ phase })).toBe("ok");
      expect(await say({ phase: "running", actualSha: execution!.revision.sha })).toBe("ok");
      return { execution: execution!, say };
    }

    it("checks out all of them, and saves what it changed in each", async () => {
      const { chat, api, revisionThere, place, read } = await beside();
      // It has to name every one of them, and as they are.
      const { repositories } = place;
      const draft = { id: randomUUID(), digest: "0".repeat(64) };
      for (const wrong of [
        repositories.slice(1),
        [repositories[0]!, repositories[0]!],
        [{ ...repositories[0]!, draft }, repositories[1]!],
      ])
        await expect(ask(chat, { place: { ...place, repositories: wrong } })).rejects.toMatchObject(
          { code: "conflict" },
        );
      await expect(
        ask(chat, { place: { ...place, repository: randomUUID() } }),
      ).rejects.toMatchObject({ code: "conflict" });

      expect(await ask(chat, { place })).toBe(true);
      const { execution, say } = await running(chat);
      expect(execution.checkouts).toMatchObject([
        { folder: "api", repo: { name: "api" }, revision: revisionThere },
        { folder: "ledger", repo: { name: "ledger", setup: ["pnpm i"] }, revision },
      ]);
      const drafts = [
        { repository: api.id, draft: content(revisionThere, randomUUID(), [file("there\n")]) },
        { repository: repo.id, draft: content(revision, randomUUID(), [file("here\n")]) },
      ];
      const changes = { saved: 2, unsaved: [] };
      expect(await say({ ...done({ changes }), drafts })).toBe("ok");
      const { draft: here, others } = await read();
      expect(here).toMatchObject({ files: [{ after: "here\n" }] });
      expect(others).toMatchObject([
        { repo: { name: "api" }, attempt: true, draft: { files: [{ after: "there\n" }] } },
      ]);
      const { receipts } = await store.executionContext(chat.task.id, 1);
      expect(receipts.at(-1)).toMatchObject({ repository: repo.id, place, result: { changes } });
    });

    it("saves nothing in a repository that the command was not given", async () => {
      const { chat, place, read } = await beside();
      await ask(chat, { place });
      const { say } = await running(chat);
      const site = (await store.listReposForUser(user.id)).find(({ name }) => name === "site")!;
      const drafts = [
        { repository: site.id, draft: content(revision, randomUUID(), [file("x\n")]) },
      ];
      await expect(say({ ...done(), drafts })).rejects.toMatchObject({ code: "conflict" });
      // The process sends its result again without them.
      expect(await say(done())).toBe("ok");
      expect(await read()).toMatchObject({ draft: undefined, others: [{ draft: undefined }] });
    });

    it("compares with the commits of all once a check failed on the same drafts", async () => {
      const { chat, api, revisionThere, place } = await beside();
      await ask(chat, { place });
      const first = await running(chat);
      const draft = content(revisionThere, randomUUID(), [file("there\n")]);
      const drafts = [{ repository: api.id, draft }];
      expect(await first.say({ ...done({ exitCode: 1 }), drafts })).toBe("ok");
      const again = { ...chat, worker: await claim(store, chat.task) };
      const drafted = {
        ...place,
        repositories: [
          { ...place.repositories[0]!, draft: { id: draft.id, digest: draft.digest } },
          place.repositories[1]!,
        ],
      };
      // That check ran before there was a draft.
      const compare = { place: drafted, baseline: true };
      await expect(ask(again, compare)).rejects.toMatchObject({ code: "conflict" });
      await ask(again, { place: drafted });
      const second = await running(again);
      expect(second.execution.checkouts?.[0]?.draft?.id).toBe(draft.id);
      expect(await second.say(done({ exitCode: 1 }))).toBe("ok");
      const last = { ...chat, worker: await claim(store, chat.task) };
      expect(await ask(last, compare)).toBe(true);
      const { execution } = await running(last);
      expect(execution).toMatchObject({ baseline: true });
      expect(execution.checkouts?.some((one) => one.draft)).toBe(false);
    });

    it("runs nothing once one of them is out of reach or has another draft", async () => {
      const lost = await beside();
      await ask(lost.chat, { place: lost.place });
      await db.pool.query("UPDATE repos SET active=false WHERE name='api'");
      expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();
      expect(await result(lost.chat.task)).toMatchObject({ failure: "access" });
      await db.pool.query("DELETE FROM tasks");
      await db.pool.query("UPDATE repos SET active=true WHERE name='api'");

      // The chat gave it up after the command was asked for.
      const without = await beside();
      await ask(without.chat, { place: without.place });
      await db.pool.query("UPDATE tasks SET options=options-'contextRepos'");
      expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();
      expect(await result(without.chat.task)).toMatchObject({ failure: "access" });
      await db.pool.query("DELETE FROM tasks");

      const changed = await beside();
      await ask(changed.chat, { place: changed.place });
      const draft = content(changed.revisionThere, randomUUID(), [file("other\n")]);
      await saveDraft(changed.chat.task, changed.api, changed.revisionThere, draft);
      expect(await store.claimWork(BOX, 60_000, limits)).toBeNull();
      expect(await result(changed.chat.task)).toMatchObject({ failure: "restore" });
    });

    it("gives no result once one of them is out of reach", async () => {
      const { chat, place } = await beside();
      await ask(chat, { place });
      const { say } = await running(chat);
      await db.pool.query("UPDATE repos SET active=false WHERE name='api'");
      expect(await say({ phase: "heartbeat" })).toBe("access");
      expect(await say(done({ stdout: "private" }))).toBe("ok");
      expect(await result(chat.task)).toMatchObject({ failure: "access", stdout: "" });
    });
  });

  it("leaves commands to a process that has boxes", async () => {
    const chat = await turn();
    await ask(chat);
    expect(await store.claimWork(BOX, 60_000, { ...limits, commands: false })).toBeNull();
    expect((await store.claimWork(BOX, 60_000, limits))?.id).toBe(chat.task.id);
  });

  it.each([
    ["was still preparing", false, { failure: "infrastructure", boxFailure: "interrupted" }],
    ["may have run", true, { failure: "uncertain", stdout: "1 test\n", truncated: true }],
  ])("tells the turn that a lost command %s", async (_, running, expected) => {
    const { task, say } = await started();
    if (running) {
      await say({ phase: "checkout" });
      await say(run);
      await say(output(1, "1 test\n"));
    }
    await db.pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [
      task.id,
    ]);
    expect(await say({ phase: "heartbeat" })).toBe("lost");
    expect(await store.recoverConversations(3)).toBe(1);
    expect(await result(task)).toMatchObject({ exitCode: null, ...expected });
    expect(await claim(store, task)).toContain("conversation:");
  });

  it("gives up on a command that nothing took for half an hour", async () => {
    const chat = await turn();
    await ask(chat);
    await db.pool.query("UPDATE tasks SET queued_at=now()-interval '31 minutes' WHERE id=$1", [
      chat.task.id,
    ]);
    expect(await store.recoverConversations(3)).toBe(1);
    expect(await result(chat.task)).toMatchObject({ failure: "expired" });
  });

  it("ends a stopped command whose process is gone", async () => {
    const { task } = await started();
    await store.requestCancel(task.id);
    await db.pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [
      task.id,
    ]);
    expect(await store.recoverConversations(3)).toBe(1);
    expect((await store.getTask(task.id))!.status).toBe("cancelled");
    expect(await result(task)).toMatchObject({ failure: "cancelled" });
  });
});

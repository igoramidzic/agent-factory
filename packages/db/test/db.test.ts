import { randomUUID } from "node:crypto";
import { initialState, parseState, StoreError, type FactoryConfig } from "@af/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, syncCatalog } from "../src/index";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { claim, config, finish, seedTask, seedUser, sleep, waitFor } from "./helpers";

describe.skipIf(!hasTestDatabase)("PgStore", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  const rejectsWith = async (promise: Promise<unknown>, code: StoreError["code"]) => {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe(code);
  };

  // Tests share one database, so each claims only its own chats by draining the queue first.
  const drainQueue = async () => {
    await db.pool.query("UPDATE tasks SET status = 'cancelled' WHERE status = 'queued'");
  };

  it("replaces only the provisional title of a first turn that went well", async () => {
    await drainQueue();
    const user = await seedUser(db, "titles@example.com");
    const task = await seedTask(db, user.id, "Help");
    const worker = await claim(db.store, task);
    const running = (await db.store.getTask(task.id))!;
    await db.store.finishOpeningTitle(task.id, "Help", "Fix retries");
    await db.store.finishOpeningTitle(task.id, "Help", "Stale");
    expect(await db.store.getTask(task.id)).toMatchObject({
      title: "Fix retries",
      status: "running",
      state: running.state,
    });
    // A short chat can finish before its title arrives.
    await finish(db.store, task, worker);
    await db.store.finishOpeningTitle(task.id, "Fix retries", "Fix the retries");
    expect((await db.store.getTask(task.id))?.title).toBe("Fix the retries");
    await db.setTask(task.id, { status: "cancelled" });
    await db.store.finishOpeningTitle(task.id, "Fix the retries", "Too late");
    expect((await db.store.getTask(task.id))?.title).toBe("Fix the retries");
  });

  it("keeps a person's title over a late generated one and announces the rename", async () => {
    const user = await seedUser(db, "renames@example.com");
    const task = await seedTask(db, user.id, "Help");
    const listener = await db.pool.connect();
    try {
      const heard: string[] = [];
      listener.on("notification", (message) => heard.push(message.payload ?? ""));
      await listener.query("LISTEN af_tasks");
      const renamed = await db.store.renameTask(task.id, "My name");
      expect(renamed).toMatchObject({ title: "My name", updatedAt: task.updatedAt });
      await waitFor(() => heard.some((payload) => payload.includes(task.id)));
    } finally {
      listener.release(true);
    }
    await db.store.finishOpeningTitle(task.id, "Help", "Generated");
    expect((await db.store.getTask(task.id))?.title).toBe("My name");
    await db.store.deleteTask(task.id);
    await expect(db.store.renameTask(task.id, "Gone")).rejects.toMatchObject({ code: "not_found" });
  });

  it("ignores a late opening title after archiving or starting another chat turn", async () => {
    const user = await seedUser(db, "chat-titles@example.com");
    const chat = await seedTask(db, user.id, "Help");
    await db.setTask(chat.id, { status: "completed" });
    await db.store.setArchived(chat.id, true);
    await db.store.finishOpeningTitle(chat.id, "Help", "Archived");
    expect((await db.store.getTask(chat.id))?.title).toBe("Help");
    await db.store.setArchived(chat.id, false);
    await db.store.postMessage(chat.id, "More details");
    await db.store.finishOpeningTitle(chat.id, "Help", "Stale");
    expect((await db.store.getTask(chat.id))?.title).toBe("Help");
    await db.store.deleteTask(chat.id);
  });

  it("bounds unsent files per user and rejects expired uploads even before cleanup", async () => {
    const user = await seedUser(db, "uploads@example.com");
    const file = { kind: "text" as const, name: "test.txt", text: "draft" };
    const expired = await db.store.uploadChatFile(user.id, file);
    expect(Date.parse(expired.expiresAt)).toBeGreaterThan(Date.now());
    await db.pool.query("UPDATE chat_uploads SET expires_at=now() WHERE id=$1", [expired.id]);
    await rejectsWith(
      db.store.createTask({
        requesterId: user.id,
        requestId: crypto.randomUUID(),
        prompt: "Read",
        title: "Read",
        options: { workflow: "conversation" },
        uploads: { ids: [expired.id], images: false },
        state: { ...initialState(), intent: "ask" },
      }),
      "invalid",
    );
    for (let i = 0; i < 24; i++) await db.store.uploadChatFile(user.id, file);
    await rejectsWith(db.store.uploadChatFile(user.id, file), "invalid");
    await db.store.sweepChatUploads();
    const rows = (
      await db.pool.query("SELECT id FROM chat_uploads WHERE requester_id=$1", [user.id])
    ).rows;
    expect(rows).toHaveLength(24);
    expect(rows).not.toContainEqual({ id: expired.id });
  });

  it("runs a chat turn with the right events", async () => {
    await drainQueue();
    const user = await seedUser(db, "life@example.com");
    const created = await seedTask(db, user.id, "life");
    expect(created).toMatchObject({ status: "queued", attempts: 0 });

    const worker = "conversation:one";
    const claimed = await db.store.claimConversation(worker, 60_000, 100);
    expect(claimed).toMatchObject({ id: created.id, status: "running" });
    expect(claimed?.startedAt).not.toBeNull();
    expect(await db.store.heartbeat(created.id, worker, 60_000)).toEqual({
      owned: true,
      cancelRequested: false,
    });
    expect((await db.store.heartbeat(created.id, "conversation:two", 60_000)).owned).toBe(false);

    await finish(db.store, created, worker);
    const done = await db.store.getTask(created.id);
    expect(done?.status).toBe("completed");
    expect(done?.finishedAt).not.toBeNull();
    expect(done?.startedAt).toEqual(claimed?.startedAt);
    expect((await db.store.heartbeat(created.id, worker, 1000)).owned).toBe(false);

    const events = await db.store.listEvents(created.id, 0, 100);
    expect(events.map((e) => e.type)).toEqual(["task.created", "task.status", "task.completed"]);
    expect(events[1]?.payload).toEqual({ status: "running", messageId: "answer-1" });
    const later = await db.store.listEvents(created.id, events[1]!.seq, 100);
    expect(later.map((e) => e.type)).toEqual(["task.completed"]);
  });

  it("never hands the same chat to two concurrent claimers", async () => {
    await drainQueue();
    const user = await seedUser(db, "race@example.com");
    for (let i = 0; i < 5; i++) await seedTask(db, user.id, `race${i}`);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        db.store.claimConversation(`conversation:${i}`, 60_000, 100),
      ),
    );
    const ids = results.filter((t) => t !== null).map((t) => t.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it("claims oldest first", async () => {
    await drainQueue();
    const user = await seedUser(db, "order@example.com");
    const first = await seedTask(db, user.id, "first");
    await seedTask(db, user.id, "second");
    await claim(db.store, first);
  });

  it("claims a chat while a row that refers to it is being written", async () => {
    await drainQueue();
    const user = await seedUser(db, "writing@example.com");
    const task = await seedTask(db, user.id, "being written about");
    const writer = await db.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        "INSERT INTO task_events (task_id, type, payload) VALUES ($1, 'task.log', '{}')",
        [task.id],
      );
      await claim(db.store, task);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });

  it("deleteTask removes a stopped chat and its history, and refuses a running one", async () => {
    await drainQueue();
    const user = await seedUser(db, "delete@example.com");

    const done = await seedTask(db, user.id, "done");
    await finish(db.store, done, await claim(db.store, done));
    expect(await db.store.loadTranscript(done.id)).not.toBeNull();
    await db.store.deleteTask(done.id);
    expect(await db.store.getTask(done.id)).toBeNull();
    expect(await db.store.listEvents(done.id, 0, 10)).toEqual([]);
    expect(await db.store.loadTranscript(done.id)).toBeNull();
    await rejectsWith(db.store.deleteTask(done.id), "not_found");

    const running = await seedTask(db, user.id, "running");
    await claim(db.store, running);
    await rejectsWith(db.store.deleteTask(running.id), "conflict");
    expect(await db.store.getTask(running.id)).not.toBeNull();
  });

  it("setArchived takes a stopped task out of the lists and brings it back, keeping everything", async () => {
    await drainQueue();
    const user = await seedUser(db, "archive@example.com");
    const listed = async (archived?: boolean) =>
      (await db.store.listTasksForUser(user.id, { limit: 10, ...(archived && { archived }) })).map(
        (task) => task.id,
      );

    const done = await seedTask(db, user.id, "done");
    await db.store.requestCancel(done.id);
    const seen: string[] = [];
    const off = await db.store.onTaskChange((n) => {
      if (n && "id" in n) seen.push(n.id);
    });
    const archived = await db.store.setArchived(done.id, true);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    // Others looking at the lists hear that it left.
    await waitFor(() => seen.includes(done.id));
    await off();
    expect(await listed()).toEqual([]);
    expect(await listed(true)).toEqual([done.id]);
    expect((await db.store.getTask(done.id))?.status).toBe("cancelled");
    expect((await db.store.listEvents(done.id, 0, 10)).length).toBeGreaterThan(0);
    // Asking again changes nothing.
    expect((await db.store.setArchived(done.id, true)).archivedAt).toEqual(archived.archivedAt);

    expect((await db.store.setArchived(done.id, false)).archivedAt).toBeUndefined();
    expect(await listed()).toEqual([done.id]);
    expect(await listed(true)).toEqual([]);

    const running = await seedTask(db, user.id, "running");
    await claim(db.store, running);
    await rejectsWith(db.store.setArchived(running.id, true), "conflict");
    await rejectsWith(db.store.setArchived(crypto.randomUUID(), true), "not_found");
  });

  it("requestCancel ends a queued chat at once and flags a running one", async () => {
    await drainQueue();
    const user = await seedUser(db, "cancel@example.com");

    const queued = await seedTask(db, user.id, "queued");
    const cancelled = await db.store.requestCancel(queued.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.finishedAt).not.toBeNull();
    expect((await db.store.listEvents(queued.id, 0, 10)).map((e) => e.type)).toEqual([
      "task.created",
      "task.cancelled",
    ]);
    expect(await db.store.claimConversation("conversation:one", 1000, 100)).toBeNull();
    expect(await db.store.requestCancel(queued.id)).toEqual(cancelled);

    const running = await seedTask(db, user.id, "running");
    const worker = await claim(db.store, running);
    expect(await db.store.requestCancel(running.id)).toMatchObject({
      status: "running",
      cancelRequested: true,
      finishedAt: null,
    });
    expect(await db.store.heartbeat(running.id, worker, 1000)).toEqual({
      owned: true,
      cancelRequested: true,
    });
    await rejectsWith(db.store.requestCancel(randomUUID()), "not_found");
  });

  it.each([
    { kind: "delta", text: "late" },
    { kind: "failed", through: 0 },
    { kind: "shutdown" },
  ] as const)("honours cancellation before the turn writes $kind", async (update) => {
    await drainQueue();
    const user = await seedUser(db, `cancel-${update.kind}@example.com`);
    const task = await seedTask(db, user.id);
    const worker = await claim(db.store, task);
    await db.store.requestCancel(task.id);
    expect(await db.store.writeConversation(task.id, worker, update)).toBe(false);
    expect(await db.store.getTask(task.id)).toMatchObject({
      status: "cancelled",
      cancelRequested: false,
    });
    expect((await db.store.listEvents(task.id, 0, 10)).at(-1)?.type).toBe("task.cancelled");
    expect((await db.store.postMessage(task.id, "resume")).status).toBe("queued");
  });

  it("postMessage requeues a stopped chat, and steers one that is working", async () => {
    await drainQueue();
    const user = await seedUser(db, "followup@example.com");
    const task = await seedTask(db, user.id, "followup");

    // Queued or running: stored as guidance for the turn in progress, chat untouched.
    const queued = await db.store.postMessage(task.id, "before it starts");
    expect(queued).toMatchObject({ status: "queued" });
    const worker = await claim(db.store, task);
    const running = await db.store.postMessage(task.id, "while it runs");
    expect(running).toMatchObject({ status: "running" });
    const steered = await db.store.listMessages(task.id, 0);
    expect(steered).toMatchObject([
      { text: "before it starts", steer: true },
      { text: "while it runs", steer: true },
    ]);
    const through = steered.at(-1)!.seq;

    await db.store.writeConversation(task.id, worker, { kind: "failed", through });
    expect((await db.store.getTask(task.id))?.error).not.toBeNull();
    const requeued = await db.store.postMessage(task.id, "try again");
    expect(requeued).toMatchObject({
      status: "queued",
      error: null,
      finishedAt: null,
      cancelRequested: false,
      attempts: 0,
    });
    const messages = await db.store.listMessages(task.id, through);
    expect(messages).toMatchObject([{ text: "try again", steer: false }]);
    expect(await db.store.listMessages(task.id, messages[0]!.seq)).toEqual([]);
    expect((await db.store.listEvents(task.id, 0, 50)).map((e) => e.type).slice(-2)).toEqual([
      "user.message",
      "task.status",
    ]);

    // It is back in the queue for any process, but takes no message while it is being cancelled.
    await claim(db.store, task);
    await db.store.requestCancel(task.id);
    await rejectsWith(db.store.postMessage(task.id, "never mind"), "conflict");
    await rejectsWith(db.store.postMessage(randomUUID(), "nobody"), "not_found");
  });

  it("goes on as the last turn did when a message says nothing about its turn", async () => {
    const user = await seedUser(db, "plain-followup@example.com");
    const task = await db.store.createTask({
      requesterId: user.id,
      prompt: "Fix it",
      title: "Fix it",
      options: { workflow: "conversation" },
      state: { ...initialState(), intent: "edit" },
    });
    const send = async (turn?: { intent: "ask" }) => {
      await db.setTask(task.id, { status: "completed" });
      const sent = await db.store.postMessage(task.id, "Go on", { requestId: randomUUID(), turn });
      return parseState(sent.state).intent;
    };
    expect(await send()).toBe("edit");
    expect(await send({ intent: "ask" })).toBe("ask");
    expect(await send()).toBe("ask");
  });

  it("replaces the transcript with each answer, without characters that JSON columns refuse", async () => {
    await drainQueue();
    const user = await seedUser(db, "transcript@example.com");
    const task = await seedTask(db, user.id);
    expect(await db.store.loadTranscript(task.id)).toBeNull();
    await finish(db.store, task, await claim(db.store, task));
    await db.store.postMessage(task.id, "Again");
    const answer = { role: "assistant", content: "ok" };
    await finish(db.store, task, await claim(db.store, task), "ok", [
      { role: "user", content: "binary \u0000 output" },
      answer,
    ]);
    expect(await db.store.loadTranscript(task.id)).toEqual([
      { role: "user", content: "binary  output" },
      answer,
    ]);
  });

  it("scopes tasks to their requester", async () => {
    const a = await seedUser(db, "scope-a@example.com");
    const b = await seedUser(db, "scope-b@example.com");
    const t1 = await seedTask(db, a.id, "a1");
    await seedTask(db, a.id, "a2");
    const t3 = await seedTask(db, b.id, "b1");

    expect((await db.store.getTaskForUser(t1.id, a.id))?.id).toBe(t1.id);
    expect(await db.store.getTaskForUser(t1.id, b.id)).toBeNull();
    const listA = await db.store.listTasksForUser(a.id, { limit: 10 });
    expect(listA.map((t) => t.title)).toEqual(["a2", "a1"]);
    expect((await db.store.listTasksForUser(b.id, { limit: 10 })).map((t) => t.id)).toEqual([
      t3.id,
    ]);

    const page = await db.store.listTasksForUser(a.id, { limit: 10, before: listA[0]!.createdAt });
    expect(page.map((t) => t.title)).toEqual(["a1"]);
    await db.store.requestCancel(t1.id);
    const cancelled = await db.store.listTasksForUser(a.id, { limit: 10, statuses: ["cancelled"] });
    expect(cancelled.map((t) => t.id)).toEqual([t1.id]);
  });

  it("finds chats and sub-agents by title, first message, repository or ID", async () => {
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const ada = (await db.store.findUserByEmail("ada@example.com"))!;
    const other = await seedUser(db, "search@example.com");
    const repo = (await db.store.listReposForUser(ada.id)).find((r) => r.name === "ledger")!;
    const chat = (title: string, prompt: string, more = {}) =>
      db.store.createTask({
        requesterId: ada.id,
        title,
        prompt,
        options: { workflow: "conversation" },
        ...more,
      });
    const ledger = await chat("Round half-cents up", "Fix the totals", { repo });
    const percent = await chat("Raise coverage to 100%", "Which files lack tests?");
    const plain = await chat("Load 1000 rows", "Is it slow?");
    const agent = { parentId: plain.id, name: "Timing", ordinal: 0 };
    const helper = await chat("Time the query", "Measure the slow load", { agent });
    await db.store.createTask({
      requesterId: other.id,
      title: "Round half-cents up",
      prompt: "",
      options: { workflow: "conversation" },
    });
    const find = async (search: string) =>
      (await db.store.listTasksForUser(ada.id, { limit: 10, search })).map((t) => t.id);
    const searched = async (search: string) =>
      (await db.store.searchChats(ada.id, search, 10)).map(({ task }) => task.id);

    expect(await find("HALF-cents")).toEqual([ledger.id]);
    expect(await find("pay/ledger")).toEqual([ledger.id]);
    expect(await find("acme/led")).toEqual([ledger.id]);
    expect(await find(percent.id)).toEqual([percent.id]);
    expect(await find("slow")).toEqual([helper.id, plain.id]);
    // What someone types is text, not a pattern.
    expect(await find("100%")).toEqual([percent.id]);
    expect(await find("half_cents")).toEqual([]);
    for (const text of ["HALF-cents", "pay/ledger", "acme/led", percent.id, "slow", "100%", "0_r"])
      expect(await searched(text)).toEqual(await find(text));
  });

  it("finds what was asked and answered, not what the agent did along the way", async () => {
    await drainQueue();
    const user = await seedUser(db, "messages@example.com");
    const stranger = await seedUser(db, "stranger@example.com");
    const find = async (search: string, limit = 10, person = user) =>
      (await db.store.searchChats(person.id, search, limit)).map(({ task, message }) => [
        task.title,
        message?.seq,
        message?.text,
      ]);
    const chat = await seedTask(db, user.id, "Slow report");
    await finish(db.store, chat, await claim(db.store, chat), "Add a trigram index.");
    await db.store.postMessage(chat.id, "Would a TRIGRAM help here?");
    const worker = await claim(db.store, chat);
    await db.store.writeConversation(chat.id, worker, {
      kind: "activity",
      activity: { id: "1", name: "bash", summary: "psql pg_trgm", phase: "started" },
    } as never);
    await finish(db.store, chat, worker, "It would, by 100%.");
    const seqs = (await db.store.listEvents(chat.id, 0, 100))
      .filter(({ type }) => ["user.message", "task.completed"].includes(type))
      .map(({ seq }) => seq);
    const [, asked, answered] = seqs;

    // The newest message that has it, whatever the case.
    expect(await find("trigram")).toEqual([["Slow report", asked, "Would a TRIGRAM help here?"]]);
    expect(await find("by 100%")).toEqual([["Slow report", answered, "It would, by 100%."]]);
    expect(await find("do slow")).toEqual([["Slow report", 0, "do Slow report"]]);
    expect(await find("slow rep")).toEqual([["Slow report", undefined, undefined]]);
    expect(await find("pg_trgm")).toEqual([]);
    expect(await find("trigram", 10, stranger)).toEqual([]);

    // A plan stands in for the answer it came with.
    await db.pool.query(
      `INSERT INTO task_events (task_id, type, payload) VALUES ($1, 'task.completed', $2)`,
      [chat.id, { turn: 3, summary: "Hidden words", plan: { title: "Plan it", text: "Shard" } }],
    );
    expect(await find("hidden words")).toEqual([]);
    expect((await find("shard")).map(([, , text]) => text)).toEqual(["Plan it\n\nShard"]);

    // Titles come first, and archived chats are found like any other.
    await db.setTask(chat.id, { status: "completed" });
    await db.store.setArchived(chat.id, true);
    const titled = await seedTask(db, user.id, "Trigram basics");
    await db.pool.query("UPDATE tasks SET created_at=now() - interval '1 year' WHERE id=$1", [
      titled.id,
    ]);
    await db.setTask(titled.id, { status: "cancelled" });
    expect((await find("trigram")).map(([title]) => title)).toEqual([
      "Trigram basics",
      "Slow report",
    ]);
    expect(await find("trigram", 1)).toHaveLength(1);
    expect((await db.store.searchChats(user.id, "shard", 10))[0]?.task.archivedAt).toBeInstanceOf(
      Date,
    );
  });

  it("onEvent hears of each new event until it unsubscribes", async () => {
    const user = await seedUser(db, "notify@example.com");
    const task = await seedTask(db, user.id);
    const seen: { taskId: string; seq: number }[] = [];
    const unsubscribe = await db.store.onEvent((n) => seen.push(n));
    await db.store.postMessage(task.id, "hi");
    const [message] = await db.store.listMessages(task.id, 0);
    await waitFor(() => seen.some((n) => n.seq === message!.seq));
    expect(seen.find((n) => n.seq === message!.seq)?.taskId).toBe(task.id);

    await unsubscribe();
    const count = seen.length;
    await db.store.postMessage(task.id, "again");
    await sleep(150);
    expect(seen).toHaveLength(count);
  });

  it("does not deliver events from a rolled back transaction", async () => {
    const user = await seedUser(db, "rollback@example.com");
    const task = await seedTask(db, user.id);
    let fired = 0;
    const unsubscribe = await db.store.onEvent(() => fired++);
    // The creation event's own notification may still be in flight on the listener socket.
    await sleep(150);
    fired = 0;
    const client = await db.pool.connect();
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO task_events (task_id, type, payload) VALUES ($1, 'task.log', '{}')",
      [task.id],
    );
    await client.query("SELECT pg_notify('af_events', '{}')");
    await client.query("ROLLBACK");
    client.release();
    await sleep(150);
    expect(fired).toBe(0);
    await unsubscribe();
  });

  it("onTaskQueued fires when a chat is created and when it goes on", async () => {
    await drainQueue();
    const user = await seedUser(db, "queued@example.com");
    let fired = 0;
    const unsubscribe = await db.store.onTaskQueued(() => fired++);
    const task = await seedTask(db, user.id);
    await waitFor(() => fired >= 1);
    await finish(db.store, task, await claim(db.store, task));
    const before = fired;
    await db.store.postMessage(task.id, "Go on");
    await waitFor(() => fired > before);
    await unsubscribe();
  });

  it("looks users up by token hash and honours revocation", async () => {
    const user = await seedUser(db, "token@example.com");
    await db.store.createApiToken({ userId: user.id, name: "laptop", tokenHash: "hash-1" });
    expect((await db.store.findUserByTokenHash("hash-1"))?.id).toBe(user.id);
    expect(await db.store.findUserByTokenHash("nope")).toBeNull();
    const { rows } = await db.pool.query<{ last_used_at: Date | null }>(
      "SELECT last_used_at FROM api_tokens WHERE token_hash = 'hash-1'",
    );
    expect(rows[0]?.last_used_at).not.toBeNull();

    expect(await db.store.revokeApiTokens(user.id)).toBe(1);
    expect(await db.store.findUserByTokenHash("hash-1")).toBeNull();
    expect(await db.store.revokeApiTokens(user.id)).toBe(0);
    expect((await db.store.findUserByEmail("TOKEN@example.com"))?.id).toBe(user.id);
  });
});

describe.skipIf(!hasTestDatabase)("syncCatalog", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  const names = (repos: { name: string }[]) => repos.map((r) => r.name);

  it("is idempotent and reports unknown members", async () => {
    const first = await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    expect(first).toMatchObject({ tlas: 2, repos: 3, users: 3 });
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toContain("nobody@example.com");
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    for (const table of ["users", "tlas", "repos", "tla_members"]) {
      const { rows } = await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(Number(rows[0]!.n)).toBe({ users: 3, tlas: 2, repos: 3, tla_members: 1 }[table]);
    }
    const ada = await db.store.findUserByEmail("ADA@example.com");
    expect(ada).toMatchObject({ displayName: "Ada", scmLogins: { gitlab: "ada" } });
  });

  it("applies visibility rules", async () => {
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const ada = (await db.store.findUserByEmail("ada@example.com"))!;
    const root = (await db.store.findUserByEmail("root@example.com"))!;
    const eve = (await db.store.findUserByEmail("eve@example.com"))!;

    expect(names(await db.store.listReposForUser(ada.id))).toEqual(["site", "api", "ledger"]);
    const adaCatalog = await db.store.listCatalogForUser(ada.id);
    expect(adaCatalog.map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(names(adaCatalog.find((t) => t.key === "PAY")!.repos)).toEqual(["api", "ledger"]);
    expect(adaCatalog[0]?.repos[0]).toMatchObject({
      tlaKey: "OPN",
      name: "site",
      scmProvider: "gitlab",
    });
    expect(adaCatalog[0]?.settings).toMatchObject({
      submission: "any-user",
      scmProvider: "gitlab",
    });

    expect((await db.store.listCatalogForUser(eve.id)).map((t) => t.key)).toEqual(["OPN"]);
    expect((await db.store.listCatalogForUser(root.id)).map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(await db.store.listCatalogForUser("00000000-0000-0000-0000-000000000000")).toEqual([]);

    const ledger = (await db.store.listReposForUser(ada.id)).find((r) => r.name === "ledger")!;
    expect(ledger).toMatchObject({ aliases: ["l"], setup: ["pnpm i"], readOnly: false });
    expect((await db.store.getRepo(ledger.id))?.tlaKey).toBe("PAY");
  });

  it("replaces membership and deactivates what left the config", async () => {
    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    const ada = (await db.store.findUserByEmail("ada@example.com"))!;
    const eve = (await db.store.findUserByEmail("eve@example.com"))!;
    const base = config();
    const pay = base.tlas[0]!;
    const smaller: FactoryConfig = {
      ...base,
      tlas: [{ ...pay, members: ["eve@example.com"], repos: [pay.repos[0]!] }],
    };
    await syncCatalog(db.pool, smaller, { scmProvider: "gitlab" });

    expect((await db.store.listCatalogForUser(ada.id)).map((t) => t.key)).toEqual([]);
    const eveCatalog = await db.store.listCatalogForUser(eve.id);
    expect(eveCatalog.map((t) => t.key)).toEqual(["PAY"]);
    expect(names(eveCatalog[0]!.repos)).toEqual(["ledger"]);

    const { rows } = await db.pool.query<{ key: string; active: boolean }>(
      "SELECT key, active FROM tlas ORDER BY key",
    );
    expect(rows).toEqual([
      { key: "OPN", active: false },
      { key: "PAY", active: true },
    ]);
    const repoCount = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM repos");
    expect(Number(repoCount.rows[0]!.n)).toBe(3);

    await syncCatalog(db.pool, config(), { scmProvider: "gitlab" });
    expect((await db.store.listCatalogForUser(ada.id)).map((t) => t.key)).toEqual(["OPN", "PAY"]);
    expect(names((await db.store.listCatalogForUser(ada.id))[1]!.repos)).toEqual(["api", "ledger"]);
  });
});

describe.skipIf(!hasTestDatabase)("conversation leases", () => {
  it("upgrades existing rows and hands a chat from one lease to the next", async () => {
    const db = await createTestDatabase();
    try {
      const { pool, store } = db;
      await pool.query(`ALTER TABLE tasks DROP CONSTRAINT conversation_lease;
        DROP INDEX conversation_message_request;
        DELETE FROM schema_migrations WHERE version='0022_conversations'`);
      const user = await seedUser(db, "chat@example.com");
      // Older than any chat here, and no process may take it.
      const old = await seedTask(db, user.id);
      await db.setTask(old.id, { options: {} });
      expect(await migrate(pool)).toEqual(["0022_conversations"]);
      const chat = await seedTask(db, user.id);
      const second = await seedTask(db, user.id);
      const owners = ["conversation:one", "conversation:two"];
      const claims = await Promise.all(owners.map((id) => store.claimConversation(id, 60000, 1)));
      expect(claims.filter(Boolean)).toHaveLength(1);
      const worker = owners[claims.findIndex(Boolean)]!;
      expect(claims.find(Boolean)?.id).toBe(chat.id);
      const revision = { provider: "git", ref: "main", sha: "a".repeat(40) } as const;
      expect(await store.writeConversation(chat.id, worker, { kind: "revision", revision })).toBe(
        true,
      );
      await store.requestCancel(second.id);
      await pool.query(
        "UPDATE tasks SET lease_expires_at = now()-interval '1 second' WHERE id=$1",
        [chat.id],
      );
      expect(await store.heartbeat(chat.id, worker, 60000)).toMatchObject({ owned: false });
      expect(await store.recoverConversations(3)).toBe(1);
      const fresh = "conversation:fresh";
      expect(await store.claimConversation(fresh, 60000, 1)).toMatchObject({
        id: chat.id,
        state: { baseBranch: "main", baseSha: revision.sha },
      });
      expect(
        await store.writeConversation(chat.id, fresh, {
          kind: "revision",
          revision: { ...revision, sha: "b".repeat(40) },
        }),
      ).toBe(false);
      expect(
        await store.writeConversation(chat.id, worker, {
          kind: "activity",
          activity: { tool: "read_file", summary: "late", phase: "started", toolCallId: "read-1" },
        }),
      ).toBe(false);
      const delta = { kind: "delta", text: "late" } as const;
      expect(await store.writeConversation(chat.id, worker, delta)).toBe(false);
      const checklist = { steps: ["Read the code", "Answer"], done: 1 };
      const listed = { kind: "checklist", checklist } as const;
      expect(await store.writeConversation(chat.id, worker, listed)).toBe(false);
      expect((await store.getTask(chat.id))?.state).not.toHaveProperty("checklist");
      expect(await store.writeConversation(chat.id, fresh, listed)).toBe(true);
      // The run that takes over goes on from it. Clients replay it as an event.
      expect(await store.getTask(chat.id)).toMatchObject({
        state: { checklist: { ...checklist, turn: 1 } },
      });
      expect((await store.listEvents(chat.id, 0, 100)).at(-1)).toMatchObject({
        type: "agent.checklist",
        payload: { role: "author", ...checklist },
      });
      expect(await store.writeConversation(chat.id, fresh, { kind: "shutdown" })).toBe(true);
      expect((await store.claimConversation(worker, 60000, 1))?.id).toBe(chat.id);
      await store.postMessage(chat.id, "later", { requestId: "later-key", queue: true });
      await store.postMessage(chat.id, "one more thing", { requestId: "key" });
      await store.postMessage(chat.id, "also later", { requestId: "second-key", queue: true });
      expect(await store.listMessages(chat.id, 0)).toMatchObject([
        { text: "one more thing", steer: true },
      ]);
      await store.writeConversation(chat.id, worker, {
        kind: "complete",
        through: 0,
        text: "first",
        messages: [],
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      });
      expect(await store.getTask(chat.id)).toMatchObject({
        status: "queued",
        state: { turn: 2, baseSha: null, baseBranch: null },
      });
      expect(await store.listMessages(chat.id, 0)).toMatchObject([
        { text: "one more thing", steer: true },
        { text: "later\n\nalso later", steer: false },
      ]);
      expect((await store.claimConversation(fresh, 60000, 1))?.id).toBe(chat.id);
      await store.requestCancel(chat.id);
      expect(await store.writeConversation(chat.id, fresh, delta)).toBe(false);
      expect(await store.getTask(chat.id)).toMatchObject({ status: "cancelled" });
      expect(
        (await store.listEvents(chat.id, 0, 100)).filter((e) => e.type === "agent.message"),
      ).toEqual([]);
    } finally {
      await db.cleanup();
    }
  });
});

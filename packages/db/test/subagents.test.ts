import { randomUUID } from "node:crypto";
import { content, initialState, parseState, subagentLimits, type Task } from "@af/core";
import { describe, expect, it } from "vitest";
import { migrate, syncCatalog, type PgStore } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { claim, config, finish, seedUser } from "./helpers";

const chat = (requesterId: string, prompt = "Compare the two parsers") => ({
  requesterId,
  requestId: randomUUID(),
  title: "Parsers",
  prompt,
  state: initialState(),
  options: { workflow: "conversation" as const, model: "model-a" },
});
const brief = (name: string, extra = {}) => ({
  name,
  brief: "Read the " + name + " and report what it does.",
  intent: "ask" as const,
  edits: false,
  maxActive: 6,
  ...extra,
});

const started = (result: Awaited<ReturnType<PgStore["spawnAgent"]>>) => {
  if (!("agent" in result)) throw new Error("refused: " + result.refused);
  return result.agent;
};
const status = async (store: PgStore, task: Pick<Task, "id">) =>
  (await store.getTask(task.id))!.status;

describe.skipIf(!hasTestDatabase)("sub-agents", () => {
  it("starts a sub-agent as a chat of its own on the parent's repository, revision and model", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      await syncCatalog(pool, config(), { scmProvider: "gitlab" });
      const user = (await store.findUserByEmail("ada@example.com"))!;
      const repo = (await store.listReposForUser(user.id)).find((r) => r.name === "ledger")!;
      const input = chat(user.id);
      const parent = await store.createTask({
        ...input,
        repo,
        state: { ...input.state, baseSha: "a".repeat(40), baseBranch: "main" },
        options: { ...input.options, effort: "high" },
      });

      // Only the turn that holds the chat may start one.
      expect(await store.spawnAgent(parent.id, "conversation:nobody", brief("Lexer"))).toEqual({
        refused: "lease",
      });
      const worker = await claim(store, parent);
      const lexer = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      expect(lexer).toMatchObject({
        requesterId: user.id,
        title: "Lexer",
        prompt: "Read the Lexer and report what it does.",
        status: "queued",
        tlaId: parent.tlaId,
        repoId: repo.id,
        agent: { parentId: parent.id, name: "Lexer", ordinal: 0 },
        options: {
          workflow: "conversation",
          model: "model-a",
          effort: "high",
          delegation: { intent: "ask", edits: false },
        },
      });
      expect(parseState(lexer.state)).toMatchObject({
        turn: 1,
        intent: "ask",
        baseSha: "a".repeat(40),
        baseBranch: "main",
      });
      expect(await store.listEvents(lexer.id, 0, 10)).toMatchObject([
        {
          type: "task.created",
          payload: { title: "Lexer", intent: "ask", from: { kind: "parent", taskId: parent.id } },
        },
      ]);

      const parser = started(
        await store.spawnAgent(
          parent.id,
          worker,
          brief("Parser", { model: "model-b", effort: "low", intent: "edit", edits: true }),
        ),
      );
      expect(parser).toMatchObject({
        agent: { ordinal: 1 },
        options: { model: "model-b", effort: "low", delegation: { intent: "edit", edits: true } },
      });
      expect(parseState(parser.state).intent).toBe("edit");

      // A name is a handle: a second start with it finds the first, whatever the case.
      expect(await store.spawnAgent(parent.id, worker, brief("lexer"))).toMatchObject({
        refused: "exists",
        existing: { id: lexer.id },
      });
      expect(await store.spawnAgent(parent.id, worker, brief("Printer", { maxActive: 2 }))).toEqual(
        { refused: "active" },
      );

      // A sub-agent starts none of its own.
      const child = await claim(store, lexer);
      expect(await store.spawnAgent(lexer.id, child, brief("Deeper"))).toEqual({
        refused: "nested",
      });

      // They are listed under their parent, not beside it, and count toward no personal limit.
      expect((await store.listTasksForUser(user.id, { limit: 10 })).map((t) => t.id)).toEqual([
        parent.id,
      ]);
      expect((await store.listAgentsOf(user.id, [parent.id])).map((t) => t.id).sort()).toEqual(
        [lexer.id, parser.id].sort(),
      );
      expect(await store.listAgentsOf(randomUUID(), [parent.id])).toEqual([]);
      expect(await store.listAgentsOf(user.id, [])).toEqual([]);
      expect((await store.listAgents(parent.id)).map((t) => t.agent?.name)).toEqual([
        "Lexer",
        "Parser",
      ]);
      const another = () => store.createTask({ ...chat(user.id), maxActiveTasks: 2 });
      await another();
      await expect(another()).rejects.toMatchObject({ code: "too_many_tasks" });
    } finally {
      await db.cleanup();
    }
  });

  it("starts a sub-agent from the draft its parent has at that moment, and never below it", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      await syncCatalog(pool, config(), { scmProvider: "gitlab" });
      const user = (await store.findUserByEmail("ada@example.com"))!;
      const repo = (await store.listReposForUser(user.id)).find((r) => r.name === "ledger")!;
      const base = { provider: "gitlab" as const, ref: "main", sha: "a".repeat(40) };
      const input = chat(user.id);
      const parent = await store.createTask({
        ...input,
        repo,
        state: { ...input.state, baseSha: base.sha, baseBranch: base.ref },
      });
      const file = (path: string, after: string) => ({
        path,
        before: null,
        after,
        mode: "100644" as const,
      });
      const save = async (
        task: Task,
        files: ReturnType<typeof file>[],
        options: { parent?: string; saved: boolean },
      ) => {
        const draft = content(base, randomUUID(), files);
        await pool.query(
          `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,parent,turn,action,digest,files,completed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,1,'edit',$8,$9,$10)`,
          [
            draft.id,
            task.id,
            user.id,
            repo.id,
            repo.slug,
            base,
            options.parent ?? null,
            draft.digest,
            JSON.stringify(draft.files),
            options.saved ? new Date() : null,
          ],
        );
        return draft;
      };
      const worker = await claim(store, parent);
      const early = started(await store.spawnAgent(parent.id, worker, brief("Early")));
      expect(await store.workingDraft(early)).toMatchObject({ draft: undefined, start: undefined });

      // An edit of the turn that starts it counts, though that turn has not ended.
      const ours = [file("api.ts", "export {};\n")];
      const draft = await save(parent, ours, { saved: false });
      const agent = started(
        await store.spawnAgent(parent.id, worker, brief("Late", { intent: "edit", edits: true })),
      );
      const working = await store.workingDraft(agent);
      expect(working.draft).toMatchObject({ digest: draft.digest, files: draft.files });
      expect(working.draft!.id).not.toBe(draft.id);
      expect(working.start).toEqual(working.draft);
      expect(working).toMatchObject({ attempt: false, recovery: false });
      const seed = working.draft!.id;

      // It is not the sub-agent's own work, so its chat shows no changes to publish.
      const untouched = await store.taskDraft(agent.id, user.id, base.sha);
      expect(untouched.files).toEqual([]);
      expect(untouched.draft).toBeUndefined();

      await finish(store, early, await claim(store, early));
      await finish(store, agent, await claim(store, agent));
      const act = (action: "undo" | "discard", expectedRevision: string) =>
        store.taskDraft(agent.id, user.id, base.sha, {
          requestId: randomUUID(),
          expectedRevision,
          expectedPartial: null,
          action,
        });
      await expect(act("undo", seed)).rejects.toThrow("changed");
      await expect(act("discard", seed)).rejects.toThrow("changed");

      // Undoing or discarding its own work goes back to where it started, not to the commit.
      for (const action of ["undo", "discard"] as const) {
        const { draft: before } = await store.workingDraft(agent);
        const own = await save(agent, [...ours, file("own.ts", "1\n")], {
          parent: before!.id,
          saved: true,
        });
        const shown = await store.taskDraft(agent.id, user.id, base.sha);
        expect(shown.files.map((f) => f.path)).toEqual(["api.ts", "own.ts"]);
        await act(action, own.id);
        const after = await store.workingDraft(agent);
        expect(after.draft?.files).toEqual(draft.files);
        expect(after.start?.id).toBe(seed);
      }
    } finally {
      await db.cleanup();
    }
  });

  it("gives a sub-agent the draft of every repository of its parent", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      await syncCatalog(pool, config(), { scmProvider: "gitlab" });
      const user = (await store.findUserByEmail("ada@example.com"))!;
      const repos = await store.listReposForUser(user.id);
      const [ledger, api] = ["ledger", "api"].map((name) => repos.find((r) => r.name === name)!);
      const base = (sha: string) => ({ provider: "gitlab" as const, ref: "main", sha });
      const [here, there] = [base("a".repeat(40)), base("b".repeat(40))];
      const source = { id: api!.id, tlaId: api!.tlaId, tla: api!.tlaKey, repo: "api" };
      const input = chat(user.id);
      const parent = await store.createTask({
        ...input,
        repo: ledger!,
        state: { ...input.state, baseSha: here.sha, baseBranch: here.ref },
        options: {
          ...input.options,
          contextRepos: [{ ...source, slug: api!.slug, revision: there }],
        },
      });
      const worker = await claim(store, parent);
      for (const [repo, revision] of [
        [ledger!, here],
        [api!, there],
      ] as const) {
        const draft = content(revision, randomUUID(), [
          { path: "new.ts", before: null, after: repo.name + "\n", mode: "100644" },
        ]);
        // Both are of the turn that starts it, which has not ended.
        await pool.query(
          `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files)
           VALUES ($1,$2,$3,$4,$5,$6,1,'edit',$7,$8)`,
          [
            draft.id,
            parent.id,
            user.id,
            repo.id,
            repo.slug,
            revision,
            draft.digest,
            JSON.stringify(draft.files),
          ],
        );
      }
      const agent = started(await store.spawnAgent(parent.id, worker, brief("Both")));
      const working = await store.workingDraft(agent);
      const starts = (after: string) => ({ files: [{ after }] });
      expect(working).toMatchObject({
        attempt: false,
        draft: starts("ledger\n"),
        start: starts("ledger\n"),
        others: [{ attempt: false, draft: starts("api\n"), start: starts("api\n") }],
      });
      // Stopping the parent says of each that nobody finished it.
      await store.requestCancel(parent.id);
      await store.writeConversation(parent.id, worker, { kind: "shutdown" });
      const left = (await store.listEvents(parent.id, 0, 100)).filter(
        ({ type, payload }) => type === "draft" && payload.phase === "partial",
      );
      expect(left).toHaveLength(2);
    } finally {
      await db.cleanup();
    }
  });

  it("stops at the number of sub-agents one chat may ever start", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "many@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const first = started(await store.spawnAgent(parent.id, worker, brief("Agent 0")));
      await pool.query(
        `INSERT INTO tasks (requester_id, prompt, title, options, state, status, parent_task_id,
           agent_name, agent_ordinal)
         SELECT requester_id, prompt, title, options, state, 'completed', parent_task_id,
           'Agent ' || n, n
         FROM tasks, generate_series(1, $2::int) n WHERE id=$1`,
        [first.id, subagentLimits.total - 1],
      );
      expect(await store.spawnAgent(parent.id, worker, brief("One more"))).toEqual({
        refused: "total",
      });
    } finally {
      await db.cleanup();
    }
  });

  it("hands each report to the parent and starts it once every sub-agent has reported", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "reports@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const lexer = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      const parser = started(await store.spawnAgent(parent.id, worker, brief("Parser")));
      await finish(store, parent, worker, "Two sub-agents are looking.");
      // Nothing to hand over yet, and nothing unread: the parent rests.
      expect(await store.deliverAgentReports()).toBe(0);
      expect(await status(store, parent)).toBe("completed");

      await finish(store, lexer, await claim(store, lexer), "The lexer is table-driven.");
      expect(await store.deliverAgentReports()).toBe(1);
      expect(await store.deliverAgentReports()).toBe(0);
      // One report is in. The parent waits for the other before it answers.
      expect(await status(store, parent)).toBe("completed");

      const failing = await claim(store, parser);
      expect(
        await store.writeConversation(parser.id, failing, { kind: "failed", through: 0 }),
      ).toBe(true);
      // What it was asked stays in its history as the main agent's words, not the requester's.
      expect(await store.loadTranscript(parser.id)).toMatchObject([
        {
          role: "user",
          content:
            "Message from the main agent that started you (not typed by the user):\n" +
            "Read the Parser and report what it does.",
          own: "",
        },
        { role: "assistant", unfinished: true },
      ]);
      expect(await store.deliverAgentReports()).toBe(1);
      expect(await store.getTask(parent.id)).toMatchObject({ status: "queued" });
      expect(parseState((await store.getTask(parent.id))!.state).turn).toBe(2);

      const reports = await store.listMessages(parent.id, 0);
      expect(reports).toMatchObject([
        {
          text: "The lexer is table-driven.",
          steer: false,
          from: { kind: "agent", taskId: lexer.id, name: "Lexer", ordinal: 0 },
          report: { outcome: "completed", turn: 1 },
        },
        {
          from: { kind: "agent", taskId: parser.id, name: "Parser", ordinal: 1 },
          report: { outcome: "failed", turn: 1 },
        },
      ]);
      expect(reports[1]!.text).not.toBe("");
      const last = reports.at(-1)!.seq;
      // The requester's own last words are what the woken turn answers to.
      expect(await store.lastRequesterMessage(parent.id)).toBe("Compare the two parsers");
      expect(await store.lastRequesterMessage(lexer.id)).toBeNull();
      // Only what the requester typed can stand as a request to publish.
      expect(await store.standingMessages(parent.id, last)).toEqual(["Compare the two parsers"]);
      expect(await store.standingMessages(lexer.id, last)).toEqual([]);
      const working = await claim(store, parent);
      const post = (text: string) =>
        store.postMessage(parent.id, text, { requestId: randomUUID() });
      await post("And make an MR");
      const mr = (await store.listMessages(parent.id, 0)).at(-1)!.seq;
      await post("PR*");
      const pr = (await store.listMessages(parent.id, 0)).at(-1)!.seq;
      // A message the turn has not read yet is left out.
      expect(await store.standingMessages(parent.id, mr)).toEqual([
        "Compare the two parsers",
        "And make an MR",
      ]);
      expect(await store.standingMessages(parent.id, pr)).toHaveLength(3);
      // Stopping the chat withdraws what was asked before it.
      await store.requestCancel(parent.id);
      await store.writeConversation(parent.id, working, { kind: "failed", through: pr });
      expect(await status(store, parent)).toBe("cancelled");
      await post("Compare them again");
      const again = (await store.listMessages(parent.id, 0)).at(-1)!.seq;
      expect(await store.standingMessages(parent.id, again)).toEqual(["Compare them again"]);
    } finally {
      await db.cleanup();
    }
  });

  it("cuts a very long report and says where the rest is", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "long@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const agent = started(await store.spawnAgent(parent.id, worker, brief("Reader")));
      await finish(store, agent, await claim(store, agent), "x".repeat(subagentLimits.report + 5));
      await store.deliverAgentReports();
      const [report] = await store.listMessages(parent.id, 0);
      expect(report!.text.startsWith("x".repeat(subagentLimits.report) + "\n\n[")).toBe(true);
      expect(report!.text).toContain("sub-agent's own chat");
      // The parent is still in its turn: it reads the report at its next step, as steering.
      expect(await status(store, parent)).toBe("running");
    } finally {
      await db.cleanup();
    }
  });

  it("carries messages both ways and starts whoever was resting", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "messages@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const agent = started(
        await store.spawnAgent(parent.id, worker, brief("Lexer", { intent: "edit", edits: true })),
      );
      expect(await store.messageAgent(parent.id, worker, "Nobody", "Hello")).toEqual({
        refused: "unknown",
      });
      expect(await store.messageAgent(parent.id, "conversation:other", "Lexer", "Hi")).toEqual({
        refused: "lease",
      });

      // A sub-agent that is waiting or working reads the message at its next step.
      expect(await store.messageAgent(parent.id, worker, "lexer", "Skip the tests")).toMatchObject({
        agent: { id: agent.id },
        started: false,
      });
      const child = await claim(store, agent);
      expect(await store.listMessages(agent.id, 0)).toMatchObject([
        { text: "Skip the tests", steer: true, from: { kind: "parent", taskId: parent.id } },
      ]);

      // Its question reaches the parent, which is still in its turn.
      expect(await store.messageParent(agent.id, "conversation:other", "Which one?", true)).toBe(
        false,
      );
      expect(await store.messageParent(agent.id, child, "Which grammar?", true)).toBe(true);
      expect(await store.listMessages(parent.id, 0)).toMatchObject([
        {
          text: "Which grammar?",
          from: { kind: "agent", taskId: agent.id, name: "Lexer", ordinal: 0 },
        },
      ]);
      expect((await store.listMessages(parent.id, 0))[0]).not.toHaveProperty("report");
      expect((await store.listMessages(parent.id, 0))[0]).not.toHaveProperty("note");
      // Each side can look up what it sent, briefs included, and nothing it was sent.
      expect(await store.sentMessages(agent.id)).toEqual([
        { to: "main agent", text: "Which grammar?" },
      ]);
      expect(await store.sentMessages(parent.id)).toEqual([
        { to: "Lexer", text: "Read the Lexer and report what it does." },
        { to: "Lexer", text: "Skip the tests" },
      ]);
      await finish(store, parent, worker);
      expect(await status(store, parent)).toBe("completed");

      // Asked of a resting parent, it starts the parent's next turn at once.
      expect(await store.messageParent(agent.id, child, "And which dialect?", true)).toBe(true);
      expect(await status(store, parent)).toBe("queued");
      const second = await claim(store, parent);

      // The requester switches the finished sub-agent to questions only. The parent's
      // next message runs with what the sub-agent was started with, no more and no less.
      await finish(store, agent, child, "Waiting for the grammar.");
      await store.postMessage(agent.id, "What did you find?", {
        requestId: randomUUID(),
        turn: { intent: "ask" },
      });
      await finish(store, agent, await claim(store, agent), "Nothing yet.");
      expect(parseState((await store.getTask(agent.id))!.state).intent).toBe("ask");
      expect(await store.messageAgent(parent.id, second, "Lexer", "Use the old one")).toMatchObject(
        { started: true, agent: { status: "queued" } },
      );
      const again = (await store.getTask(agent.id))!;
      expect(parseState(again.state)).toMatchObject({ turn: 3, intent: "edit" });
      expect((await store.listMessages(agent.id, 0)).at(-1)).toMatchObject({
        text: "Use the old one",
        steer: false,
        from: { kind: "parent", taskId: parent.id },
      });

      // An archived sub-agent was closed by the requester.
      await finish(store, agent, await claim(store, agent));
      await store.setArchived(agent.id, true);
      expect(await store.messageAgent(parent.id, second, "Lexer", "More")).toEqual({
        refused: "closed",
      });
    } finally {
      await db.cleanup();
    }
  });

  it("leaves a sub-agent that is stopping or publishing alone, and a parent that is publishing", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "busy@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const lexer = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      const parser = started(await store.spawnAgent(parent.id, worker, brief("Parser")));

      // The requester stopped it: its turn is ending and takes no more work or questions.
      const stopping = await claim(store, lexer);
      await store.requestCancel(lexer.id);
      expect(await store.messageAgent(parent.id, worker, "Lexer", "One more thing")).toEqual({
        refused: "stopping",
      });
      expect(await store.messageParent(lexer.id, stopping, "Which grammar?", true)).toBe(false);
      expect(await store.listMessages(lexer.id, 0)).toEqual([]);

      // A finished one whose changes are being published is not started again meanwhile.
      await finish(store, parser, await claim(store, parser), "The parser is recursive.");
      await pool.query("UPDATE tasks SET publication_id=gen_random_uuid() WHERE id=$1", [
        parser.id,
      ]);
      expect(await store.messageAgent(parent.id, worker, "Parser", "Now the tests")).toEqual({
        refused: "publishing",
      });
      expect(await status(store, parser)).toBe("completed");

      // A report still reaches a parent that is publishing. It starts no turn there.
      await store.writeConversation(lexer.id, stopping, { kind: "failed", through: 0 });
      expect(await status(store, lexer)).toBe("cancelled");
      await finish(store, parent, worker);
      await pool.query("UPDATE tasks SET publication_id=gen_random_uuid() WHERE id=$1", [
        parent.id,
      ]);
      expect(await store.deliverAgentReports()).toBe(2);
      expect(await status(store, parent)).toBe("completed");
      expect(
        (await store.listMessages(parent.id, 0)).map(({ from, report }) => [
          from?.kind === "agent" && from.name,
          report?.outcome,
        ]),
      ).toEqual([
        ["Parser", "completed"],
        ["Lexer", "cancelled"],
      ]);
    } finally {
      await db.cleanup();
    }
  });

  it("keeps a report quiet when the requester drove the sub-agent's turn", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "quiet@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const agent = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      await finish(store, parent, worker);
      await finish(store, agent, await claim(store, agent), "First report.");
      await store.deliverAgentReports();
      await finish(store, parent, await claim(store, parent), "Here is the summary.");

      await store.postMessage(agent.id, "Also check the comments", {
        requestId: randomUUID(),
        turn: { intent: "ask" },
      });
      await finish(store, agent, await claim(store, agent), "The comments are fine.");
      expect(await store.deliverAgentReports()).toBe(1);
      // The parent hears of it in its next turn. It does not start one for it.
      expect(await status(store, parent)).toBe("completed");
      const seen = parseState((await store.getTask(parent.id))!.state).lastMessageSeq;
      expect(await store.listMessages(parent.id, seen)).toMatchObject([
        { text: "The comments are fine.", report: { outcome: "completed", turn: 2 } },
      ]);
    } finally {
      await db.cleanup();
    }
  });

  it("reports a stopped sub-agent, and leaves a stopped parent to its requester", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "stopped@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const lexer = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      const parser = started(await store.spawnAgent(parent.id, worker, brief("Parser")));
      await finish(store, parent, worker);

      await store.requestCancel(lexer.id);
      expect(await status(store, lexer)).toBe("cancelled");
      expect(await store.deliverAgentReports()).toBe(1);
      expect(await store.listMessages(parent.id, 0)).toMatchObject([
        { from: { name: "Lexer" }, report: { outcome: "cancelled", turn: 1 } },
      ]);
      expect(await status(store, parent)).toBe("completed");

      // Stopping the parent does not stop its sub-agents, and their reports then wait.
      await finish(store, parser, await claim(store, parser), "The parser is recursive.");
      await store.deliverAgentReports();
      const turn = await claim(store, parent);
      await store.postMessage(parent.id, "Also compare their speed", { requestId: randomUUID() });
      await store.requestCancel(parent.id);
      await store.writeConversation(parent.id, turn, { kind: "failed", through: 0 });
      expect(await status(store, parent)).toBe("cancelled");
      // The stopped turn keeps what it was told, with the requester's own words apart:
      // only those count as a request still open.
      const kept = (await store.loadTranscript(parent.id)) as {
        content: string;
        own?: string;
      }[];
      expect(kept.at(-2)).toMatchObject({ role: "user", own: "Also compare their speed" });
      expect(kept.at(-2)!.content).toContain(
        'Report from sub-agent "Parser", which finished its turn.',
      );
      expect(kept.at(-2)!.content).toContain("Also compare their speed");
      await store.postMessage(lexer.id, "Carry on", {
        requestId: randomUUID(),
        turn: { intent: "ask" },
      });
      await store.requestCancel(lexer.id);
      await store.deliverAgentReports();
      expect(await status(store, parent)).toBe("cancelled");
    } finally {
      await db.cleanup();
    }
  });

  it("stops starting a chat for its sub-agents after too many unanswered messages", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "loop@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const agent = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      await finish(store, parent, worker);
      const child = await claim(store, agent);
      await pool.query(
        `INSERT INTO task_events (task_id, type, payload)
         SELECT $1, 'user.message', $2::jsonb FROM generate_series(1, $3::int)`,
        [
          parent.id,
          JSON.stringify({ text: "Again?", from: { kind: "parent", taskId: parent.id } }),
          subagentLimits.messages,
        ],
      );
      expect(await store.messageParent(agent.id, child, "One more question", true)).toBe(true);
      expect(await status(store, parent)).toBe("completed");
      // The requester's next message picks everything up.
      await store.postMessage(parent.id, "What is going on?", {
        requestId: randomUUID(),
        turn: { intent: "ask" },
      });
      expect(await status(store, parent)).toBe("queued");
      expect(await store.lastRequesterMessage(parent.id)).toBe("What is going on?");
    } finally {
      await db.cleanup();
    }
  });

  it("archives and deletes sub-agents with their parent", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const user = await seedUser(db, "family@example.com");
      const parent = await store.createTask(chat(user.id));
      const worker = await claim(store, parent);
      const lexer = started(await store.spawnAgent(parent.id, worker, brief("Lexer")));
      const parser = started(await store.spawnAgent(parent.id, worker, brief("Parser")));
      await finish(store, parent, worker);

      await expect(store.setArchived(parent.id, true)).rejects.toMatchObject({ code: "conflict" });
      const running = await claim(store, lexer);
      await expect(store.deleteTask(parent.id)).rejects.toMatchObject({ code: "conflict" });
      await finish(store, lexer, running);
      await finish(store, parser, await claim(store, parser));
      await store.deliverAgentReports();
      await finish(store, parent, await claim(store, parent));

      // Restoring the parent restores them all, also one that was archived by itself.
      await store.setArchived(parser.id, true);
      expect((await store.listAgentsOf(user.id, [parent.id])).map((t) => t.id)).toEqual([lexer.id]);
      expect((await store.setArchived(parent.id, true)).archivedAt).toBeInstanceOf(Date);
      expect((await store.getTask(lexer.id))!.archivedAt).toBeInstanceOf(Date);
      expect(
        (await store.listTasksForUser(user.id, { limit: 10, archived: true })).map((t) => t.id),
      ).toHaveLength(3);
      expect((await store.setArchived(parent.id, false)).archivedAt).toBeUndefined();
      expect((await store.getTask(lexer.id))!.archivedAt).toBeUndefined();
      expect((await store.getTask(parser.id))!.archivedAt).toBeUndefined();
      // One is read beside its parent, so restoring it brings the parent back too.
      await store.setArchived(parent.id, true);
      expect((await store.setArchived(lexer.id, false)).archivedAt).toBeUndefined();
      expect((await store.getTask(parent.id))!.archivedAt).toBeUndefined();
      expect((await store.getTask(parser.id))!.archivedAt).toBeInstanceOf(Date);

      await store.deleteTask(parent.id);
      expect(await store.getTask(lexer.id)).toBeNull();
      expect(await store.getTask(parser.id)).toBeNull();
    } finally {
      await db.cleanup();
    }
  });

  it("upgrades existing chats without touching them", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "upgrade@example.com");
      const existing = await store.createTask(chat(user.id));
      const events = await store.listEvents(existing.id, 0, 10);
      await pool.query(`ALTER TABLE tasks DROP CONSTRAINT tasks_agent,
          DROP COLUMN parent_task_id, DROP COLUMN agent_name, DROP COLUMN agent_ordinal,
          DROP COLUMN agent_report;
        DELETE FROM schema_migrations WHERE version='0042_subagents'`);
      expect(await migrate(pool)).toEqual(["0042_subagents"]);
      expect(await store.getTask(existing.id)).toEqual(existing);
      expect(existing).not.toHaveProperty("agent");
      expect(await store.listEvents(existing.id, 0, 10)).toEqual(events);
      // A name without a parent, or a report on an ordinary chat, is refused by the database.
      await expect(
        pool.query("UPDATE tasks SET agent_name='Stray' WHERE id=$1", [existing.id]),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        pool.query(`UPDATE tasks SET agent_report='{}'::jsonb WHERE id=$1`, [existing.id]),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await db.cleanup();
    }
  });
});

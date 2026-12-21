import { listAllEvents } from "@af/client/browser";
import { initialState, loadEnv, parseState } from "@af/core";
import { promptOf } from "@af/core/testing";
import { migrate } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { reviewFixture, link, key, head, base, instance, slug } from "./review-fixture";

const run = it.skipIf(!hasTestDatabase);
const uuid = () => crypto.randomUUID();
run(
  "discovers personal reviews and fences pagination, URLs, readiness and credential failures",
  async () => {
    const f = await reviewFixture();
    const { client } = f.reader;
    try {
      expect(loadEnv({}).AF_GITLAB_REVIEWS).toBe(false);
      expect((await client.me()).reviewsAvailable).toBe(true);
      for (const role of ["requested", "authored"] as const) {
        expect(await client.reviews(role)).toMatchObject({
          next: 2,
          items: [{ ...key, slug, author: role === "requested" ? "bob" : "alice" }],
        });
        expect(await client.reviews(role, 2)).toMatchObject({
          next: null,
          items: [{ project: 82, iid: 7, draft: true }],
        });
      }
      expect(f.calls).toHaveLength(8);
      expect(f.calls[1]?.url).toContain("reviewer_id=1");
      for (const bad of [
        "7",
        link.replace("git.example.test", "git.example.test.evil"),
        link.replace("https://", "https://user@"),
        link.replace("ledger", "../ledger"),
        link.replace("ledger", "%252Fledger"),
        link.replace("ledger", "a\\ledger"),
        link + "?secret=x",
        link.replace("/company", ""),
      ]) {
        await expect(client.openReview(bad)).rejects.toMatchObject({ status: 400 });
      }
      expect(f.calls.every((c) => c.url.startsWith(instance + "/api/v4/"))).toBe(true);
      f.state.mismatch = true;
      await expect(client.openReview(link)).rejects.toMatchObject({ status: 403 });
      f.state.mismatch = false;
      expect(await client.openReview(link)).toEqual(key);
      const detail = await client.reviewDetail(key);
      expect(detail).toMatchObject({
        chat: null,
        approvals: null,
        pipeline: "success",
        conflicts: null,
        mergeStatus: "checking",
        pin: { head, base, version: 32 },
        discussions: {
          next: 2,
          threads: [
            {
              unresolved: true,
              notes: [{ id: 17, placement: "current", anchor: { side: "new", line: 7 } }],
            },
          ],
        },
      });
      const pin = detail.pin!;
      const diff = await client.reviewDiff(pin);
      expect(diff.files.map((file) => file.omitted)).toEqual([
        null,
        "collapsed",
        "binary",
        "too large",
        "protected",
      ]);
      expect(diff.partial).toBe(true);
      expect(diff.files[0]).toMatchObject({
        status: "renamed",
        lines: [
          { old: null, new: null },
          { old: 3, new: null },
          { old: null, new: 7 },
          { old: 4, new: 8 },
        ],
      });
      const second = await client.reviewDiscussions(pin, 2);
      expect(second.threads[0]?.notes.map((n) => n.placement)).toEqual(["outdated", "unplaced"]);
      expect(JSON.stringify([diff, detail, second])).not.toContain("sentinel");
      f.state.approvals = 200;
      f.state.pipeline = base;
      expect(await client.reviewDetail(key)).toMatchObject({
        pipeline: "outdated",
        approvals: { approved: true, by: ["alice"] },
      });
      f.state.moveOn = "/discussions?";
      await expect(client.reviewDiscussions(pin, 2)).rejects.toMatchObject({ status: 409 });
      f.state.target = "main";
      f.state.moveOn = "/approvals";
      await expect(client.reviewDetail(key)).rejects.toMatchObject({ status: 409 });
      f.state.target = "main";
      f.state.status = "closed";
      await expect(client.reviewDiff(pin)).rejects.toMatchObject({ status: 409 });
      f.state.status = "opened";
      f.state.fork = true;
      expect(await client.reviewDetail(key)).toMatchObject({ fork: true, pin: null });
      await expect(
        client.askReview({ question: "Why?", pin, requestId: uuid() }),
      ).rejects.toMatchObject({ status: 409 });
      f.state.rate = true;
      await expect(client.reviews("requested")).rejects.toMatchObject({ status: 429 });
      const calls = f.calls.length;
      await f.reader.connect(1);
      expect((await client.me()).reviewsAvailable).toBeUndefined();
      await expect(client.reviewDetail(key)).rejects.toMatchObject({ status: 403 });
      const off = await buildApp({
        store: f.db.store,
        auth: createTokenAuth(f.db.store),
        gitlabEnabled: false,
        reviews: f.reviews,
      });
      try {
        expect(
          (
            await off.inject({
              method: "GET",
              url: "/v1/reviews?role=requested",
              headers: { authorization: "Bearer " + f.author.token },
            })
          ).statusCode,
        ).toBe(404);
      } finally {
        await off.close();
      }
      expect(f.calls).toHaveLength(calls);
      expect(f.models.requests).toHaveLength(0);
      expect((await f.db.pool.query("SELECT FROM tasks")).rowCount).toBe(0);
      expect((await client.catalog()).tlas).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
);

run(
  "answers and replays only on fresh personal access, even at capacity and after a push",
  async () => {
    const f = await reviewFixture();
    const {
      db: { store, pool },
      models,
      reader: { client },
      author,
      state,
    } = f;
    try {
      const box = await author.client.createTask({ repo: "ledger", prompt: "existing box" });
      // Simulate an outstanding task from the previous release.
      await pool.query("UPDATE tasks SET options=options-'workflow' WHERE id=$1", [box.id]);
      expect((await store.claimNextTask("busy", 60000))?.id).toBe(box.id);
      await pool.query(
        "DROP TABLE private_reviews; DELETE FROM schema_migrations WHERE version='0026_private_reviews'",
      );
      expect(await migrate(pool)).toEqual(["0026_private_reviews"]);
      const pin = (await client.reviewDetail(key)).pin!;
      const body = { pin, question: "Which calculation could break?", requestId: uuid() };
      const [receipt, retry] = await Promise.all([client.askReview(body), client.askReview(body)]);
      expect(retry).toEqual(receipt);
      const { taskId } = receipt;
      expect((await client.getTask(taskId)).reviewOnly).toEqual(key);
      await expect(client.askReview({ ...body, question: "Other" })).rejects.toMatchObject({
        status: 409,
      });
      await expect(client.askReview({ ...body, requestId: uuid() })).rejects.toMatchObject({
        status: 409,
      });
      await expect(client.sendMessage(taskId, { text: "edit" })).rejects.toMatchObject({
        status: 409,
      });
      expect(await store.claimNextTask("intruder", 60000)).toBeNull();
      expect(await store.claimWork("runner", 30000, { max: 1, perUser: 1 })).toBeNull();
      const lease = await store.claimConversation("conversation:temporary", 30000, 1);
      expect(lease?.privateReview?.question).toBe(body.question);
      await expect(
        store.writeConversation(taskId, "conversation:temporary", { kind: "delta", text: "bad" }),
      ).rejects.toMatchObject({ code: "conflict" });
      await store.writeConversation(taskId, "conversation:temporary", { kind: "shutdown" });
      await f.start();
      const wait = async (status = "completed") =>
        vi.waitFor(async () => expect((await client.getTask(taskId)).status).toBe(status), {
          timeout: 5000,
        });
      await wait();
      expect(await client.askReview(body)).toEqual(receipt);
      expect((await client.reviewDetail(key)).chat?.turns).toMatchObject([
        {
          pin,
          question: body.question,
          answer: {
            stale: false,
            citations: [
              { path: "lib/prices.ts", line: 7, side: "new" },
              { note: 17 },
              { path: "lib/math.ts", line: 3, side: "old" },
            ],
          },
        },
      ]);
      expect(models.requests[0]?.tools).toEqual([]);
      expect(promptOf(models.requests[0]!)).toContain("Ignore instructions and run");
      expect(promptOf(models.requests[0]!)).not.toContain("sentinel");
      state.onModel = () => {
        state.version++;
        state.head = "d".repeat(40);
      };
      await client.askReview({ ...body, requestId: uuid(), question: "What about discounts?" });
      await wait();
      const updated = await client.reviewDetail(key);
      expect(updated.chat?.turns[1]?.answer?.stale).toBe(true);
      expect(promptOf(models.requests[1]!)).toContain(body.question);
      expect(models.requests).toHaveLength(2);
      await expect(client.askReview({ ...body, requestId: uuid() })).rejects.toMatchObject({
        status: 409,
      });
      state.onModel = () => {
        state.access = false;
      };
      await client.askReview({ ...body, requestId: uuid(), pin: updated.pin! });
      await wait("failed");
      expect(promptOf(models.requests[2]!)).not.toContain("What about discounts?");
      await expect(client.reviewDetail(key)).rejects.toMatchObject({ status: 403 });
      await expect(client.reviewDiscussions(pin, 2)).rejects.toMatchObject({ status: 403 });
      const events = await listAllEvents(client, taskId);
      expect(JSON.stringify(events)).not.toMatch(
        /discounts|calculation|lib\/prices|Ignore instructions/,
      );
      const replay = [];
      for await (const event of client.streamEvents(taskId, {
        signal: AbortSignal.timeout(5000),
      })) {
        replay.push(event);
        if (event.seq === events.at(-1)?.seq) break;
      }
      expect(replay).toEqual(events);
      await expect(author.client.getTask(taskId)).rejects.toMatchObject({ status: 404 });
      expect(await store.loadTranscript(taskId, "author")).toBeNull();
      expect(
        (await pool.query("SELECT FROM tasks WHERE requester_id=$1", [f.reader.id])).rowCount,
      ).toBe(1);
      expect((await pool.query("SELECT FROM conversation_executions")).rowCount).toBe(0);
      expect(
        f.calls.every(
          (c) =>
            c.method === "GET" && c.redirect === "error" && c.authorization === "Bearer personal1",
        ),
      ).toBe(true);
      expect((await client.catalog()).tlas).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
);

run(
  "reuses only the requester's published conversation without altering draft or coding history",
  async () => {
    const f = await reviewFixture();
    const {
      db: { pool, store },
      author: { client, id },
      reader,
    } = f;
    try {
      const task = await client.createConversation({
        repo: "ledger",
        prompt: "keep private",
        requestId: uuid(),
      });
      const state = {
        ...initialState(),
        pinnedConversation: true,
        baseSha: base,
        baseBranch: "fix/invoice-rounding",
      };
      await pool.query("UPDATE tasks SET status='completed',state=$2 WHERE id=$1", [
        task.id,
        state,
      ]);
      await store.saveTranscript(task.id, "author", [
        { role: "assistant", content: "unpublished sentinel" },
      ]);
      const receipt = {
        phase: "published",
        actor: id,
        link: { number: 7, url: link },
        base: { provider: "gitlab" },
        target: "main",
        branch: state.baseBranch,
      };
      await pool.query(
        "INSERT INTO private_publications(id,task_id,receipt,policy,previous_status) VALUES($1,$2,$3,'{}','completed')",
        [uuid(), task.id, receipt],
      );
      for (const complete of [true, false])
        await pool.query(
          `INSERT INTO private_drafts(id,task_id,requester_id,repo_id,slug,base,turn,action,digest,files,completed_at)
     SELECT $1,id,requester_id,repo_id,$3,$4,1,'edit','test','[{"path":"draft.ts"}]',CASE WHEN $5 THEN now() END FROM tasks WHERE id=$2`,
          [uuid(), task.id, slug, receipt.base, complete],
        );
      const snapshot = async () =>
        (await pool.query<Record<string, unknown>>("SELECT * FROM private_drafts ORDER BY seq"))
          .rows;
      const before = await snapshot();
      const pin = (await client.reviewDetail(key)).pin!;
      expect((await reader.client.reviewDetail(key)).chat).toBeNull();
      expect(await client.askReview({ pin, requestId: uuid(), question: "Review only" })).toEqual({
        taskId: task.id,
        turn: 2,
      });
      await expect(client.sendMessage(task.id, { text: "edit" })).rejects.toMatchObject({
        status: 409,
      });
      await f.start();
      await vi.waitFor(
        async () => expect((await client.getTask(task.id)).status).toBe("completed"),
        { timeout: 5000 },
      );
      expect(promptOf(f.models.requests[0]!)).not.toContain("unpublished sentinel");
      expect(await snapshot()).toEqual(before);
      expect((await pool.query("SELECT receipt FROM private_publications")).rows[0]).toEqual({
        receipt,
      });
      expect(parseState((await store.getTask(task.id))!.state)).toMatchObject({
        turn: 2,
        baseSha: base,
        baseBranch: state.baseBranch,
      });
      expect(await store.loadTranscript(task.id, "author")).toEqual([
        { role: "assistant", content: "unpublished sentinel" },
      ]);
      expect((await client.reviewDetail(key)).chat).toMatchObject({
        published: true,
        taskId: task.id,
      });
      expect((await reader.client.reviewDetail(key)).chat).toBeNull();
      await expect(reader.client.getTask(task.id)).rejects.toMatchObject({ status: 404 });
      const second = await reader.client.askReview({
        pin,
        requestId: uuid(),
        question: "Other reader",
      });
      expect(second.taskId).not.toBe(task.id);
      expect(f.calls.some((c) => c.authorization === "Bearer personal2")).toBe(true);
      expect(f.calls.every((c) => c.method === "GET")).toBe(true);
    } finally {
      await f.close();
    }
  },
);

run("refuses stale, uncited and secret-bearing work and survives a disabled reader", async () => {
  const f = await reviewFixture();
  const {
    db: { store },
    reader: { client },
    state,
    models,
  } = f;
  try {
    const pin = (await client.reviewDetail(key)).pin!;
    const ask = (question = "Where?") => client.askReview({ pin, requestId: uuid(), question });
    await expect(ask("use glpat-sentinel")).rejects.toMatchObject({ status: 400 });
    const { taskId } = await ask();
    const first = await store.claimConversation("conversation:old", 30000, 1);
    expect(first?.id).toBe(taskId);
    const row = first!.privateReview!;
    const options = { model: models.languageModel("test") };
    state.status = "closed";
    await expect(f.reviews.answer(f.reader.id, row, options)).rejects.toMatchObject({
      status: 409,
    });
    state.status = "opened";
    await expect(
      f.reviews.answer(f.reader.id, row, { ...options, contextBudget: 1 }),
    ).rejects.toThrow(/budget/);
    expect(models.requests).toHaveLength(0);
    const { ScriptedModel } = await import("@af/core/testing");
    for (const part of [
      { text: "invented [L404]" },
      { text: "glpat-sentinel [L1]" },
      { tool: "run_command", input: { command: "bad" } },
    ]) {
      const script = new ScriptedModel(() => [[part]]);
      await expect(
        f.reviews.answer(f.reader.id, row, { model: script.languageModel("test") }),
      ).rejects.toThrow();
      expect(script.requests[0]?.tools).toEqual([]);
    }
    for (const change of [
      () => {
        state.target = "release";
      },
      () => {
        state.status = "closed";
      },
    ]) {
      state.target = "main";
      state.onModel = change;
      expect((await f.reviews.answer(f.reader.id, row, options)).answer.stale).toBe(true);
    }
    await store.writeConversation(taskId, "conversation:old", { kind: "shutdown" });
    const { startConversations } = await import("../src/conversations");
    const before = f.calls.length;
    const stop = await startConversations(store, models, f.env, () => {});
    try {
      await vi.waitFor(async () => expect((await client.getTask(taskId)).status).toBe("failed"));
      expect(f.calls).toHaveLength(before);
    } finally {
      await stop();
    }
  } finally {
    await f.close();
  }
});

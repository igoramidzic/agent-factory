import { randomUUID } from "node:crypto";
import { awaitsApproval, initialState, parseState, StoreError, type MessageTurn } from "@af/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SideChats } from "../src/side-chats";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "../src/testing";
import { claim, seedUser } from "./helpers";

const plan = { title: "Reject empty emails", text: "Check the address first." };

describe.skipIf(!hasTestDatabase)("plan mode", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.cleanup();
  });

  const conflicts = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe("conflict");
  };
  /** A chat of its own, that starts in plan mode. */
  async function chat(planning = true) {
    await db.pool.query("UPDATE tasks SET status = 'cancelled' WHERE status = 'queued'");
    const user = await seedUser(db, randomUUID() + "@example.com");
    const task = await db.store.createTask({
      requesterId: user.id,
      prompt: "Reject empty emails",
      title: "Emails",
      options: { workflow: "conversation" },
      state: { ...initialState(), intent: "edit", ...(planning && { planning }) },
    });
    const { id } = task;
    const state = async () => parseState((await db.store.getTask(id))!.state);
    return {
      id,
      user,
      state,
      send: (text: string, turn?: Partial<MessageTurn>, queue?: boolean) =>
        db.store.postMessage(
          id,
          text,
          randomUUID(),
          turn && { intent: "edit", ...turn },
          undefined,
          queue,
        ),
      start: () => claim(db.store, task),
      /** Ends the turn, with a plan or only in words. */
      finish: async (worker: string, proposed?: typeof plan) => {
        const through = (await db.store.listMessages(id, 0)).at(-1)?.seq ?? 0;
        const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
        await db.store.writeConversation(id, worker, {
          kind: "complete",
          through,
          text: "Ready",
          usage,
          messages: [],
          ...(proposed && { plan: proposed }),
        });
        return (await state()).proposedPlan?.seq;
      },
      events: async () =>
        (await db.store.listEvents(id, 0, 100)).map(({ type, payload }) => ({
          type,
          ...payload,
        })),
    };
  }

  it("keeps a plan with the answer it ended, and waits for a decision on it", async () => {
    const { id, start, finish, state, events } = await chat();
    const seq = await finish(await start(), plan);
    expect(await state()).toMatchObject({ planning: true, proposedPlan: { seq, turn: 1 } });
    expect(awaitsApproval(await state())).toBe(true);
    expect(await db.store.plan(id, seq!)).toEqual(plan);
    // Another event of the chat holds none, and neither does the same event for another chat.
    expect(await db.store.plan(id, seq! - 1)).toBeUndefined();
    expect(await db.store.plan((await chat()).id, seq!)).toBeUndefined();
    expect((await events()).at(-1)).toMatchObject({ type: "task.completed", plan });
    // A side chat about this one can be asked about the plan.
    const lines = JSON.stringify(await new SideChats(db.pool).activity(id));
    expect(lines).toContain(plan.title);
    expect(lines).toContain(plan.text);
  });

  it("goes ahead with exactly the plan that waits, once, and turns the mode off", async () => {
    const { send, start, finish, state, events } = await chat();
    const seq = (await finish(await start(), plan))!;
    await conflicts(send("Go ahead", { approvesPlan: seq - 1 }));
    await send("Go ahead", { approvesPlan: seq });
    expect(await state()).toMatchObject({
      planning: false,
      turn: 2,
      proposedPlan: { approved: 2 },
    });
    expect((await events()).findLast(({ type }) => type === "user.message")).toMatchObject({
      approvesPlan: seq,
      planning: false,
    });
    await conflicts(send("Go ahead", { approvesPlan: seq }));
    await finish(await start());
    await conflicts(send("Go ahead", { approvesPlan: seq }));
  });

  it("stays in plan mode when a plan is to change, and then only takes the next one", async () => {
    const { send, start, finish, state } = await chat();
    const first = (await finish(await start(), plan))!;
    await send("Also trim it");
    expect(await state()).toMatchObject({ planning: true, turn: 2 });
    expect(awaitsApproval(await state())).toBe(false);
    const second = (await finish(await start(), { ...plan, text: "Trim, then check." }))!;
    expect(second).toBeGreaterThan(first);
    await conflicts(send("Go ahead", { approvesPlan: first }));
    await send("Go ahead", { approvesPlan: second });
    expect(await state()).toMatchObject({ planning: false });
  });

  it("takes no approval once the mode was turned off, or in a chat without a plan", async () => {
    const { send, start, finish, state } = await chat();
    const seq = (await finish(await start(), plan))!;
    await send("Never mind, what does it do now?", { planning: false });
    await finish(await start());
    expect(await state()).toMatchObject({ planning: false });
    await conflicts(send("Go ahead", { approvesPlan: seq }));
    const other = await chat();
    await other.finish(await other.start());
    await conflicts(other.send("Go ahead", { approvesPlan: seq }));
  });

  it("leaves a turn at work as it began: a message that switches the mode waits for the next", async () => {
    const { id, send, start, finish, state, events } = await chat(false);
    const worker = await start();
    await send("Be brief");
    await send("Plan the rest first", { planning: true });
    expect((await events()).slice(-2)).toMatchObject([
      { type: "user.message", steer: true },
      { type: "message.queued", planning: true },
    ]);
    expect((await state()).planning).toBeUndefined();
    const waiting = (await db.store.listEvents(id, 0, 100)).at(-1)!;
    await conflicts(db.store.actOnQueuedMessage(id, { action: "steer", seq: waiting.seq }));
    // One that says what the mode already is reaches the agent now.
    await send("And short", { planning: false });
    expect((await events()).at(-1)).toMatchObject({ type: "user.message", steer: true });
    await finish(worker);
    expect(await state()).toMatchObject({ planning: true, turn: 2 });
  });

  it("goes by the last queued message that says anything of the mode", async () => {
    const { send, start, finish, state } = await chat(false);
    const worker = await start();
    await send("Plan it", { planning: true }, true);
    await send("No, just do it", { planning: false }, true);
    await send("Quickly", {}, true);
    await finish(worker);
    expect(await state()).toMatchObject({ planning: false, turn: 2 });
  });

  it("takes the same new chat with another mode for other work", async () => {
    const user = await seedUser(db, randomUUID() + "@example.com");
    const requestId = randomUUID();
    const create = (planning?: true) =>
      db.store.createTask({
        requesterId: user.id,
        prompt: "Fix it",
        title: "Fix it",
        requestId,
        options: { workflow: "conversation" },
        state: { ...initialState(), intent: "edit", ...(planning && { planning }) },
      });
    const { id } = await create(true);
    expect(await create(true)).toMatchObject({ id, replayed: true });
    await conflicts(create());
  });
});

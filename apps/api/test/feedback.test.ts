import { randomUUID } from "node:crypto";
import { API_PREFIX, feedbackLimits, ROUTES, type SaveFeedbackInput } from "@af/core";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import { newPerson, serve, testDatabase } from "./fixture";

const model = "vertex:gemini-3-pro";

async function setup() {
  const db = await testDatabase();
  const { store } = db;
  const baseUrl = await serve(store, { taskModels: { available: [model], default: model } });
  const person = (name: string, isAdmin = false) => newPerson(store, baseUrl, name, isAdmin);
  const ada = await person("Ada");
  const { id } = await ada.createConversation({ prompt: "Why?", model, requestId: randomUUID() });
  /** What the agent said, in the order in which it said it. */
  const said = async (type: "agent.message" | "task.completed", text: string) => {
    await db.addEvent(id, type, { messageId: randomUUID(), text, summary: text });
    return (await ada.listEvents(id)).events.at(-1)!.seq;
  };
  return {
    ...db,
    baseUrl,
    ada,
    person,
    id,
    said,
  };
}

it.skipIf(!hasTestDatabase)(
  "keeps the latest feedback on each response and on the chat, until it is taken back",
  async () => {
    const { ada, id, said, pool, store } = await setup();
    expect(await ada.chatFeedback(id)).toEqual({ feedback: [] });
    const first = await said("task.completed", "Because.");
    const stopped = await said("agent.message", "Let me");

    const rated = { seq: first, rating: "good" as const, reasons: [], details: "" };
    expect(await ada.saveFeedback(id, { seq: first, rating: "good" })).toEqual({
      feedback: [rated],
    });
    const changed: SaveFeedbackInput = {
      seq: first,
      rating: "bad",
      reasons: ["speed", "other", "speed"],
      details: "  Took an hour.\n",
    };
    const kept = { ...changed, reasons: ["speed", "other"], details: "Took an hour." };
    expect(await ada.saveFeedback(id, changed)).toEqual({ feedback: [kept] });
    await ada.saveFeedback(id, { seq: stopped, rating: "bad" });
    const chat = { seq: null, rating: "fine" as const, reasons: [], details: "" };
    const all = await ada.saveFeedback(id, { seq: null, rating: "fine" });
    expect(all.feedback).toMatchObject([chat, kept, { seq: stopped, rating: "bad" }]);

    await ada.saveFeedback(id, { seq: null, rating: null });
    await ada.saveFeedback(id, { seq: stopped, rating: null });
    expect(await ada.chatFeedback(id)).toEqual({ feedback: [kept] });

    await ada.cancel(id);
    await store.deleteTask(id);
    expect((await pool.query("SELECT 1 FROM chat_feedback")).rows).toEqual([]);
  },
);

it.skipIf(!hasTestDatabase)(
  "takes feedback only from the owner, on what the agent said and in a form that others can read",
  async () => {
    const { ada, baseUrl, person, id, said } = await setup();
    const seq = await said("task.completed", "Because.");
    for (const other of [await person("Eve"), await person("Root", true)]) {
      await expect(other.chatFeedback(id)).rejects.toMatchObject({ status: 404 });
      await expect(other.saveFeedback(id, { seq, rating: "bad" })).rejects.toMatchObject({
        status: 404,
      });
    }
    const anonymous = await fetch(baseUrl + API_PREFIX + ROUTES.feedback(id));
    expect(anonymous.status).toBe(401);

    const question = (await ada.listEvents(id)).events[0]!.seq;
    for (const missing of [question, seq + 1])
      await expect(ada.saveFeedback(id, { seq: missing, rating: "good" })).rejects.toMatchObject({
        status: 404,
      });
    for (const invalid of [
      { seq, rating: "fine" },
      { seq: 0, rating: "good" },
      { seq, rating: "good", details: "a".repeat(feedbackLimits.details + 1) },
      { seq, rating: "good", details: "a\0b" },
      { seq, rating: "bad", details: "It printed ghp_" + "a1B2".repeat(9) },
    ] satisfies SaveFeedbackInput[])
      await expect(ada.saveFeedback(id, invalid)).rejects.toMatchObject({ status: 400 });
    expect(await ada.chatFeedback(id)).toEqual({ feedback: [] });
  },
);

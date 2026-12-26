import { randomUUID } from "node:crypto";
import { createClient } from "@af/client";
import { API_PREFIX, feedbackLimits, ROUTES, type SaveFeedbackInput } from "@af/core";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";

const model = "vertex:gemini-3-pro";

async function setup() {
  const db = await createTestDatabase();
  const { store } = db;
  const app = await buildApp({
    store,
    auth: createTokenAuth(store),
    taskModels: { available: [model], default: model },
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  async function person(name: string, isAdmin = false) {
    const token = generateToken();
    const user = await store.upsertUser({
      email: name.toLowerCase() + "@example.com",
      displayName: name,
      isAdmin,
      scmLogins: {},
    });
    await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
    return createClient({ baseUrl, token });
  }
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
    close: async () => {
      await app.close();
      await db.cleanup();
    },
  };
}

it.skipIf(!hasTestDatabase)(
  "keeps the latest feedback on each response and on the chat, until it is taken back",
  async () => {
    const { ada, id, said, pool, store, close } = await setup();
    try {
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
    } finally {
      await close();
    }
  },
);

it.skipIf(!hasTestDatabase)(
  "takes feedback only from the owner, on what the agent said and in a form that others can read",
  async () => {
    const { ada, baseUrl, person, id, said, close } = await setup();
    try {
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
    } finally {
      await close();
    }
  },
);

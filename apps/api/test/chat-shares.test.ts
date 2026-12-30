import { randomUUID } from "node:crypto";
import type { AgentFactoryClient } from "@af/client";
import { API_PREFIX, ROUTES } from "@af/core";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import { newPerson, serve, testDatabase, tokenFor } from "./fixture";

const model = "vertex:gemini-3-pro";

async function setup() {
  const db = await testDatabase();
  const { store } = db;
  const baseUrl = await serve(store, { taskModels: { available: [model], default: model } });
  const person = (name: string, isAdmin = false) => newPerson(store, baseUrl, name, isAdmin);
  const ask = async (client: AgentFactoryClient, prompt: string) =>
    client.createConversation({ prompt, model, requestId: randomUUID() });
  /** Runs the queued turn of a chat to its end, as the service would. */
  async function answer(id: string, text: string | null) {
    const worker = "conversation:" + randomUUID();
    expect((await store.claimConversation(worker, 60_000, 8))?.id).toBe(id);
    const through = (await store.listMessages(id, 0)).at(-1)?.seq ?? 0;
    expect(
      await store.writeConversation(
        id,
        worker,
        text === null
          ? { kind: "failed", through, reason: "SECRET-FAILURE" }
          : {
              kind: "complete",
              through,
              text,
              usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
              messages: [{ role: "assistant", content: text }],
            },
      ),
    ).toBe(true);
  }
  return {
    ...db,
    baseUrl,
    person,
    ask,
    answer,
  };
}

it.skipIf(!hasTestDatabase)(
  "shares messages and answers as a copy that the owner updates, stops and shares again",
  async () => {
    const chats = await setup();
    const { store, person, ask, answer, baseUrl } = chats;
    const ada = await person("Ada");
    const eve = await person("Eve");
    const root = await person("Root", true);
    const { id } = await ask(ada, "Why is checkout slow?");
    expect(await ada.chatShare(id)).toEqual({ share: null, preview: null });

    // Everything else an event can carry stays behind.
    for (const [type, payload] of [
      ["agent.message", { messageId: "answer-1", text: "SECRET-DRAFT" }],
      ["agent.tool", { tool: "read_file", summary: "SECRET-TOOL", output: "SECRET-OUTPUT" }],
      ["execution", { phase: "output", text: "SECRET-COMMAND" }],
      ["task.log", { text: "SECRET-LOG" }],
      ["user.message", { text: "SECRET-REPORT", from: { kind: "agent", name: "Scout" } }],
      ["user.message", { text: "SECRET-AUTOMATION", source: "automatic" }],
    ] as const)
      await chats.addEvent(id, type, payload);
    await chats.addEvent(id, "user.message", { text: "Look at the cart.", fileCount: 2 });
    await answer(id, "The cart query has no index.");

    const { preview, share } = await ada.chatShare(id);
    expect(share).toBeNull();
    expect(preview?.messages).toMatchObject([
      { role: "requester", text: "Why is checkout slow?" },
      { role: "requester", text: "Look at the cart.", files: 2 },
      { role: "assistant", text: "The cart query has no index." },
    ]);
    expect(JSON.stringify(preview)).not.toContain("SECRET");

    const shared = await ada.shareChat(id, { through: preview!.through });
    const { token } = shared.share!;
    expect(shared.share).toMatchObject({ outdated: false });
    const copy = await eve.sharedChat(token);
    expect(copy).toMatchObject({ sharedBy: "Ada", messages: preview!.messages });
    expect(copy).not.toHaveProperty("chatId");
    expect((await ada.sharedChat(token)).chatId).toBe(id);

    // The link opens the copy and nothing else, for anyone but the owner.
    const refused = { status: 404 };
    for (const client of [eve, root]) {
      await expect(client.getTask(id)).rejects.toMatchObject(refused);
      await expect(client.listEvents(id)).rejects.toMatchObject(refused);
      await expect(client.chatShare(id)).rejects.toMatchObject(refused);
      await expect(client.stopSharingChat(id)).rejects.toMatchObject(refused);
      await expect(client.shareChat(id, { through: preview!.through })).rejects.toMatchObject(
        refused,
      );
      expect((await client.listTasks()).tasks).toEqual([]);
    }
    const anonymous = await fetch(baseUrl + API_PREFIX + ROUTES.sharedChat(token));
    expect(anonymous.status).toBe(401);
    const signedIn = await fetch(baseUrl + API_PREFIX + ROUTES.sharedChat(token), {
      headers: { authorization: "Bearer " + (await tokenFor(store, "eve@example.com")) },
    });
    expect(signedIn.headers.get("cache-control")).toBe("private, no-store");

    // Later work stays private until the owner updates the copy.
    await ada.sendMessage(id, { text: "Add the index.", requestId: randomUUID() });
    await answer(id, null);
    await store.renameTask(id, "Checkout index");
    expect(await eve.sharedChat(token)).toEqual(copy);
    const later = await ada.chatShare(id);
    expect(later.share).toMatchObject({ token, outdated: true });
    const updated = await ada.shareChat(id, { through: later.preview!.through });
    expect(updated.share).toMatchObject({ token, outdated: false });
    const next = await eve.sharedChat(token);
    expect(next.title).toBe("Checkout index");
    expect(next.messages.slice(3)).toMatchObject([
      { role: "requester", text: "Add the index." },
      { role: "stopped" },
    ]);
    expect(JSON.stringify(next)).not.toContain("SECRET");

    expect((await ada.stopSharingChat(id)).share).toBeNull();
    await expect(eve.sharedChat(token)).rejects.toMatchObject(refused);
    const again = await ada.shareChat(id, { through: later.preview!.through });
    expect(again.share!.token).not.toBe(token);
    await expect(eve.sharedChat(token)).rejects.toMatchObject(refused);
    await expect(eve.sharedChat("not-a-token")).rejects.toMatchObject(refused);

    await ada.deleteTask(id);
    await expect(eve.sharedChat(again.share!.token)).rejects.toMatchObject(refused);
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "shares only through the end of a turn of the same chat, and never a review",
  async () => {
    const chats = await setup();
    const { store, pool, person, ask, answer } = chats;
    const ada = await person("Ada");
    const { id: adaId } = (await ada.me()).user;
    const first = await ask(ada, "First");
    await answer(first.id, "One");
    const second = await ask(ada, "Second");
    await answer(second.id, "Two");
    const other = (await ada.chatShare(second.id)).preview!.through;
    const [created] = (await ada.listEvents(first.id)).events;
    for (const through of [other, created!.seq])
      await expect(ada.shareChat(first.id, { through })).rejects.toMatchObject({
        status: 409,
      });
    expect((await ada.chatShare(first.id)).share).toBeNull();

    // A review turn in a chat is read with the reader's own access, so its answer is left out.
    await pool.query(
      `INSERT INTO private_reviews (task_id,turn,requester_id,request_id,scope,pin,question)
         VALUES ($1,1,$2,$3,'{}','{}','SECRET')`,
      [first.id, adaId, randomUUID()],
    );
    expect((await ada.chatShare(first.id)).preview?.messages).toMatchObject([
      { role: "requester", text: "First" },
    ]);

    const review = await store.createTask({
      requesterId: adaId,
      title: "Review !1",
      prompt: "Open Reviews to read this conversation.",
      options: { workflow: "conversation", reviewOnly: { project: 1, iid: 1 } },
    });
    await expect(ada.chatShare(review.id)).rejects.toMatchObject({ status: 409 });
  },
  30000,
);

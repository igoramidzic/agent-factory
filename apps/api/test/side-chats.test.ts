import { createClient, listAllEvents } from "@af/client/browser";
import { loadEnv } from "@af/core";
import { ScriptedModel, promptOf } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { createModelRegistry } from "@af/models";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { titleOptions } from "../src/bootstrap";
import { createSideChats } from "../src/side-chats";

it.skipIf(!hasTestDatabase)(
  "keeps side exchanges private, tool-free and separate until the owner confirms the exact request once",
  async () => {
    const db = await createTestDatabase();
    const { store } = db;
    const model = "vertex:gemini-3-pro";
    const alternate = "anthropic:claude-sonnet-4-5";
    const taskModels = { available: [model, alternate], default: model };
    const env = loadEnv({ AF_PROFILE: "local" });
    const models = new ScriptedModel((_, __, request) => {
      const question = promptOf(request).split("Latest side question\n").at(-1);
      if (question === "Please do that") return [[{ text: "REQUEST\nAdd one retry." }]];
      if (question === "Call a tool") return [[{ tool: "edit_files", input: {} }]];
      return [[{ text: "One retry would help." }]];
    });
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      sideChats: createSideChats(store, models, env),
      taskModels,
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      async function client(name: string) {
        const token = generateToken();
        const user = await store.upsertUser({
          email: name + "@example.com",
          displayName: name,
          isAdmin: name === "other",
          scmLogins: {},
        });
        await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
        return createClient({ baseUrl, token });
      }
      const owner = await client("owner");
      const other = await client("other");
      const task = await owner.createConversation({
        prompt: "Explain timeouts",
        model,
        effort: "high",
        requestId: crypto.randomUUID(),
      });
      expect(task.sideChatAvailable).toBe(true);
      const id = task.id;
      const running = await store.claimConversation("conversation:main", 60_000, 1);
      expect(running).toMatchObject({ id, status: "running" });
      const chatId = crypto.randomUUID();
      const input = { chatId, id: crypto.randomUUID(), after: 0, question: "What would help?" };
      await expect(other.sideChats(id)).rejects.toMatchObject({ status: 404 });
      await expect(other.askSideChat(id, input)).rejects.toMatchObject({ status: 404 });
      await expect(owner.askSideChat(id, { ...input, question: " " })).rejects.toMatchObject({
        status: 400,
      });
      await expect(owner.askSideChat(id, { ...input, model: "unknown" })).rejects.toMatchObject({
        status: 400,
      });
      await store.appendEvent(id, "agent.message", {
        messageId: "in-flight",
        text: "Investigating slow calls.",
      });
      // A long streaming answer must not push the prior chat out of context.
      await db.pool.query(
        `INSERT INTO task_events (task_id,type,payload)
         SELECT $1,'agent.message',jsonb_build_object('messageId','in-flight','text',' more')
         FROM generate_series(1,200)`,
        [id],
      );
      await store.appendEvent(id, "task.log", { text: "Never include this log" });
      await store.appendEvent(id, "execution", { phase: "output", text: "Raw command output" });
      await store.appendEvent(id, "draft", {
        phase: "saved",
        files: [{ path: "payments.ts", action: "edit" }],
      });
      for (const done of [0, 1])
        await store.appendEvent(id, "agent.checklist", {
          role: "author",
          messageId: "in-flight",
          steps: ["Find slow calls", "Add a timeout"],
          done,
        });
      const before = await store.getTask(id);
      const events = await listAllEvents(owner, id);
      const answer = await owner.askSideChat(id, input);
      expect(answer).toMatchObject({
        model,
        effort: "high",
        kind: "answer",
        question: input.question,
        text: "One retry would help.",
        sent: false,
      });
      expect(await owner.askSideChat(id, input)).toEqual(answer);
      expect(models.requests).toHaveLength(1);
      expect(await store.tokenUsage(before!.requesterId, "UTC")).toMatchObject([{ tokens: 15 }]);
      expect(models.requests[0]).toMatchObject({ model, tools: [], reasoning: "high" });
      const context = promptOf(models.requests[0]!);
      expect(context).toContain("Explain timeouts");
      expect(context).toContain("Investigating slow calls.");
      expect(context).not.toContain("Never include");
      expect(context).not.toContain("Raw command output");
      expect(context).toContain("payments.ts");
      // How far along the work is, as it stands now.
      expect(context).toContain("1 done of [");
      expect(context).toContain("Add a timeout");
      expect(context).not.toContain("0 done of");
      const action = { ...input, question: "Please do that", id: crypto.randomUUID() };
      await expect(owner.askSideChat(id, action)).rejects.toMatchObject({ status: 409 });
      await store.appendEvent(id, "user.message", { text: "Focus on HTTP." });
      const change = { ...action, after: 1, model: alternate, effort: "low" as const };
      const request = await owner.askSideChat(id, change);
      expect(request).toMatchObject({ kind: "request", text: "Add one retry.", sent: false });
      expect(request).toMatchObject({ model: alternate, effort: "low" });
      expect(models.requests[1]).toMatchObject({ model: alternate, reasoning: "low", tools: [] });
      expect(await owner.askSideChat(id, change)).toEqual(request);
      await expect(owner.askSideChat(id, { ...change, model })).rejects.toMatchObject({
        status: 409,
      });
      await expect(owner.askSideChat(id, { ...change, effort: "high" })).rejects.toMatchObject({
        status: 409,
      });
      expect(promptOf(models.requests[1]!)).toContain(answer.text);
      expect(promptOf(models.requests[1]!)).toContain("Focus on HTTP.");
      const next = {
        ...input,
        chatId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        question: "Unrelated",
      };
      await owner.askSideChat(id, next);
      expect(models.requests[2]).toMatchObject({ model, reasoning: "high" });
      expect(promptOf(models.requests[2]!)).not.toContain(answer.text);
      expect((await owner.sideChats(id)).chats.map((c) => c.id)).toEqual([next.chatId, chatId]);
      expect((await owner.sideChats(id, chatId)).turns).toEqual([answer, request]);
      await owner.askSideChat(id, { ...input, after: 2, id: crypto.randomUUID() });
      expect(models.requests[3]).toMatchObject({ model: alternate, reasoning: "low", tools: [] });
      await expect(
        owner.askSideChat(id, {
          ...next,
          id: crypto.randomUUID(),
          after: 1,
          question: "Call a tool",
        }),
      ).rejects.toMatchObject({ status: 502 });
      expect(await store.getTask(id)).toEqual(before);
      expect(await store.loadTranscript(id, "author")).toBeNull();
      expect((await store.heartbeat(id, "conversation:main", 60_000)).owned).toBe(true);
      expect(await listAllEvents(owner, id)).toHaveLength(events.length + 1);
      const send = {
        text: request.text,
        sideChatId: chatId,
        requestId: request.id,
        turn: { intent: "ask" as const },
      };
      await expect(other.sendMessage(id, send)).rejects.toMatchObject({ status: 404 });
      await expect(owner.sendMessage(id, { ...send, text: "Different" })).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        owner.sendMessage(id, { ...send, sideChatId: next.chatId }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(owner.sendMessage(id, { ...send, queue: true })).rejects.toMatchObject({
        status: 422,
      });
      await owner.sendMessage(id, send);
      await owner.sendMessage(id, send);
      expect((await owner.sideChats(id, chatId)).turns[1]?.sent).toBe(true);
      expect((await owner.getTask(id)).model).toBe(model);
      const after = await listAllEvents(owner, id);
      expect(after.filter((e) => e.payload.sideChatId)).toMatchObject([
        { type: "user.message", payload: { text: request.text, sideChatId: chatId, steer: true } },
      ]);
      expect(JSON.stringify(after)).not.toContain(answer.text);
      expect(JSON.stringify(after)).not.toContain(input.question);

      // Only the confirmed text joins the owner's completed conversation.
      const completedChat = await store.createTask({
        requesterId: before!.requesterId,
        prompt: "Review retries",
        title: "Retries",
        options: { workflow: "conversation" },
      });
      await store.updateTask(completedChat.id, { status: "completed" });
      expect(await owner.sideChats(completedChat.id)).toMatchObject({
        models: taskModels,
        mainModel: env.AF_AUTHOR_MODEL,
      });
      await expect(other.getTask(completedChat.id)).rejects.toMatchObject({ status: 404 });
      await expect(other.sideChats(completedChat.id)).rejects.toMatchObject({ status: 404 });
      await expect(other.askSideChat(completedChat.id, input)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        owner.sendMessage(completedChat.id, { ...send, turn: undefined }),
      ).rejects.toMatchObject({ status: 409 });
      const answerForTask = await owner.askSideChat(completedChat.id, input);
      expect(models.requests.at(-1)?.model).toBe(env.AF_AUTHOR_MODEL);
      const share = {
        sideChatId: chatId,
        requestId: answerForTask.id,
        text: answerForTask.question,
      };
      expect((await owner.sendMessage(completedChat.id, share)).status).toBe("queued");
      await owner.sendMessage(completedChat.id, share);
      await expect(other.listEvents(completedChat.id)).rejects.toMatchObject({ status: 404 });
      const visible = await listAllEvents(owner, completedChat.id);
      expect(visible.filter((e) => e.type === "user.message")).toMatchObject([
        { payload: { text: input.question, sideChatId: chatId } },
      ]);
      expect(JSON.stringify(visible)).not.toContain(answerForTask.text);
      await expect(other.sideChats(completedChat.id, chatId)).rejects.toMatchObject({
        status: 404,
      });

      // Side questions still work on old tasks, but sharing must not reopen one.
      const legacy = await store.createTask({
        requesterId: before!.requesterId,
        prompt: "Old task",
        title: "Previous run",
        options: {},
      });
      await store.updateTask(legacy.id, { status: "completed" });
      const comment = await owner.askSideChat(legacy.id, input);
      await expect(
        owner.sendMessage(legacy.id, {
          sideChatId: chatId,
          requestId: comment.id,
          text: comment.question,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await owner.sideChats(legacy.id, chatId)).turns).toEqual([comment]);
      expect(comment.sent).toBe(false);
      expect((await owner.getTask(legacy.id)).status).toBe("completed");
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
);

it.skipIf(!hasTestDatabase)(
  "names a side chat once from its first question and keeps the question if naming fails",
  async () => {
    const db = await createTestDatabase();
    const { store } = db;
    const env = loadEnv({ AF_PROFILE: "local", ANTHROPIC_API_KEY: "test" });
    const models = new ScriptedModel(() => [[{ text: "Three attempts." }]]);
    const titles = ["Explain payment retry limits", ""];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      const text = titles.shift();
      if (!text) return new Response(null, { status: 503 });
      return Response.json({
        id: "msg_title",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 40, output_tokens: 5 },
      });
    });
    const naming = titleOptions(
      { ...env, AF_TITLE_MODEL: "anthropic:claude-sonnet-5-5" },
      store,
      createModelRegistry(env, { fetch }),
    );
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      sideChats: createSideChats(store, models, env, naming.titleModel),
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const token = generateToken();
      const user = await store.upsertUser({
        email: "owner@example.com",
        displayName: "owner",
        isAdmin: false,
        scmLogins: {},
      });
      await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name: "owner" });
      const owner = createClient({ baseUrl, token });
      const task = await owner.createConversation({
        prompt: "Explain retries",
        requestId: crypto.randomUUID(),
      });
      const chatId = crypto.randomUUID();
      const question = "how many times do paymnts retry?";
      await owner.askSideChat(task.id, { chatId, id: crypto.randomUUID(), after: 0, question });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]![1]?.body).toContain(question);
      // Later questions keep the name.
      await owner.askSideChat(task.id, {
        chatId,
        id: crypto.randomUUID(),
        after: 1,
        question: "And refunds?",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      const other = crypto.randomUUID();
      await owner.askSideChat(task.id, {
        chatId: other,
        id: crypto.randomUUID(),
        after: 0,
        question: "Who wrote this?",
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect((await owner.sideChats(task.id)).chats).toEqual([
        { id: other, title: "Who wrote this?" },
        { id: chatId, title: "Explain payment retry limits" },
      ]);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
);

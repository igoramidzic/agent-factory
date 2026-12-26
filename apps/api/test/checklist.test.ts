import { createClient, listAllEvents } from "@af/client";
import { loadEnv } from "@af/core";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";

it.skipIf(!hasTestDatabase)(
  "saves each step of the agent's list, and hands an unfinished one to the next turn",
  async () => {
    const db = await createTestDatabase();
    const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const token = generateToken();
    const user = await db.store.upsertUser({
      email: "ada@example.com",
      displayName: "Ada",
      isAdmin: false,
      scmLogins: {},
    });
    await db.store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
    const client = createClient({ baseUrl, token });
    const list = (done: number, steps: string[] | null, intro: string | null = null) => ({
      tool: "update_checklist",
      input: { intro, steps, done },
    });
    const write = (name: string) => ({
      tool: "write_document",
      input: { name, title: name, content: "# Draft" },
    });
    const steps = ["Draft the plan", "Draft the risks", "Compare both"];
    const intro = "I'll draft both documents.";
    const models = new ScriptedModel((_, __, request) =>
      promptOf(request).includes("Thanks")
        ? [[{ text: "You're welcome." }]]
        : promptOf(request).includes("Go on")
          ? [[{ text: "Compared." }]]
          : [
              [list(0, steps, intro), write("plan.md")],
              [list(1, null), write("risks.md")],
              [{ text: "Which matters more?" }],
            ],
    );
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const settled = (id: string, turns: number) =>
      vi.waitFor(
        async () => expect(await client.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 20000, interval: 100 },
      );
    try {
      const chat = await client.createConversation({
        prompt: "Write a plan and its risks, then compare them",
        requestId: crypto.randomUUID(),
      });
      await settled(chat.id, 1);
      await client.sendMessage(chat.id, { text: "Go on" });
      await settled(chat.id, 2);
      await client.sendMessage(chat.id, { text: "Thanks" });
      await settled(chat.id, 3);
      expect(warn).not.toHaveBeenCalled();
      const shown = (await listAllEvents(client, chat.id)).flatMap((event) =>
        event.type === "agent.checklist" ? [event.payload] : [],
      );
      expect(shown).toMatchObject([
        { intro, steps, done: 0 },
        // The answer came before the last step, so nothing is checked off with it.
        { intro, steps, done: 1 },
      ]);
      const [, next, later] = models.startsOf("other").map(promptOf);
      expect(next).toContain("your previous turn ended with");
      // Only the turn right after it hears of it.
      expect(later).not.toContain("your previous turn ended with");
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

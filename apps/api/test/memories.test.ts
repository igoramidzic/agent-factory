import { ApiError, createClient } from "@af/client";
import { API_PREFIX, loadEnv, ROUTES, type FactoryConfig, type ModelRegistry } from "@af/core";
import { messageOf, promptOf, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";

const catalog: FactoryConfig = {
  version: 1,
  defaults: { scmProvider: "gitlab" },
  users: ["ada", "eve"].map((name) => ({
    email: name + "@example.com",
    name,
    admin: false,
    scm: {},
  })),
  tlas: [],
};

/** An API over a fresh database with two people signed in. */
async function setup(models?: ModelRegistry) {
  const db = await createTestDatabase();
  await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
  const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
  const app = await buildApp({
    store: db.store,
    auth: createTokenAuth(db.store),
    taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    ...(models && { memoryModel: () => models.languageModel("first") }),
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const [ada, eve] = await Promise.all(
    ["ada", "eve"].map(async (name) => {
      const user = await db.store.findUserByEmail(name + "@example.com");
      const token = generateToken();
      await db.store.createApiToken({
        userId: user!.id,
        name: "test",
        tokenHash: hashToken(token),
      });
      return { token, client: createClient({ baseUrl, token }) };
    }),
  );
  return {
    db,
    env,
    baseUrl,
    ada: ada!,
    eve: eve!,
    close: async () => {
      await app.close();
      await db.cleanup();
    },
  };
}

const status = (error: unknown) => (error instanceof ApiError ? error.status : undefined);
const failsWith = (code: number) => (error: unknown) => status(error) === code;

it.skipIf(!hasTestDatabase)(
  "learns in one chat, says so without the text, and knows it in the next",
  async () => {
    const isCheck = (system: string) => system.startsWith("Decide whether a proposed change");
    const models = new ScriptedModel((_, request) => {
      if (isCheck(request.system)) return [[{ text: "SAVE" }], [{ text: "I’ll use pnpm." }]];
      return promptOf(request).endsWith("I always use pnpm")
        ? [
            [
              {
                tool: "update_memory",
                input: { remember: [{ text: "Prefers pnpm", replaces: [] }], forget: [] },
              },
            ],
          ]
        : [[{ text: "With pnpm." }]];
    });
    const { ada, eve, db, env, close } = await setup();
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const chat = async (person: typeof ada, prompt: string) => {
      const { id } = await person.client.createConversation({
        prompt,
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () => expect((await person.client.getTask(id)).status).toBe("completed"),
        { timeout: 20000, interval: 50 },
      );
      return id;
    };
    try {
      const first = await chat(ada, "I always use pnpm");
      const [memory, ...others] = (await ada.client.memories()).memories;
      expect(memory).toMatchObject({ text: "Prefers pnpm", taskId: first });
      expect(others).toEqual([]);
      const { events } = await ada.client.listEvents(first, { limit: 200 });
      expect(events.filter((event) => event.type === "agent.tool")).toMatchObject([
        { payload: { tool: "update_memory", phase: "started" } },
        { payload: { phase: "finished", memory: { saved: [memory!.id], forgotten: 0 } } },
      ]);
      expect(JSON.stringify(events)).not.toContain("Prefers pnpm");

      await chat(ada, "How do I install?");
      expect(promptOf(models.requests.at(-1)!)).toContain("Prefers pnpm");
      await chat(eve, "How do I install?");
      expect(messageOf(models.requests.at(-1)!)).toBe("How do I install?");
      expect(promptOf(models.requests.at(-1)!)).not.toContain("Prefers pnpm");

      // Turned off, a chat neither knows it nor can add to it.
      await ada.client.setMemoryEnabled(false);
      await chat(ada, "How do I install?");
      const { system, tools } = models.requests.at(-1)!;
      expect(promptOf(models.requests.at(-1)!)).not.toContain("Prefers pnpm");
      expect(system).toContain("turned memory off");
      expect(tools).not.toContainEqual({ name: "update_memory" });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "lets people read, change, clear and turn off their own memories only",
  async () => {
    const { ada, eve, baseUrl, close } = await setup();
    try {
      const { memories } = await ada.client.changeMemories({
        remember: [{ text: " Prefers\n pnpm " }, { text: "Likes tea" }],
      });
      expect(memories.map(({ text }) => text)).toEqual(["Prefers pnpm", "Likes tea"]);
      const [{ id }] = memories as [(typeof memories)[0]];
      expect(
        (await ada.client.changeMemories({ remember: [{ text: "Uses npm", replaces: [id] }] }))
          .memories[0],
      ).toMatchObject({ id, text: "Uses npm" });

      await expect(eve.client.changeMemories({ forget: [id] })).rejects.toSatisfy(failsWith(404));
      expect(await eve.client.memories()).toEqual({ enabled: true, memories: [] });
      for (const text of ["", "x".repeat(301), "hidden\u200Btext", "password = 'hunter2222'"])
        await expect(ada.client.changeMemories({ remember: [{ text }] })).rejects.toSatisfy(
          failsWith(400),
        );
      await expect(ada.client.changeMemories({})).rejects.toSatisfy(failsWith(400));

      expect(await ada.client.setMemoryEnabled(false)).toMatchObject({ enabled: false });
      expect((await ada.client.memories()).memories).toHaveLength(2);
      expect(await ada.client.clearMemories()).toEqual({ enabled: false, memories: [] });

      const response = await fetch(baseUrl + API_PREFIX + ROUTES.memories, {
        headers: { authorization: "Bearer " + ada.token },
      });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect((await fetch(baseUrl + API_PREFIX + ROUTES.memories)).status).toBe(401);
      // Without a model there is nobody to ask.
      await expect(ada.client.askMemory({ message: "Hi" })).rejects.toSatisfy(failsWith(404));
    } finally {
      await close();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "imports a memory for each line of a text",
  async () => {
    const { ada, eve, close } = await setup();
    try {
      await ada.client.changeMemories({ remember: [{ text: "Prefers pnpm" }] });
      const { memories } = await ada.client.importMemories(
        "- Likes tea\r\n\n  * Works in Ohio\nPrefers pnpm\n",
      );
      expect(memories.map(({ text }) => text)).toEqual([
        "Prefers pnpm",
        "Likes tea",
        "Works in Ohio",
      ]);
      expect((await eve.client.memories()).memories).toEqual([]);

      const lines = Array.from({ length: 45 }, (_, n) => `Fact ${n}`);
      expect((await eve.client.importMemories(lines.join("\n"))).memories).toHaveLength(45);
      const more = Array.from({ length: 60 }, (_, n) => `Another fact ${n}`);
      await expect(eve.client.importMemories(more.join("\n"))).rejects.toSatisfy(failsWith(409));

      for (const text of ["", " \n", "x".repeat(301), Array(101).fill("Likes tea").join("\n")])
        await expect(ada.client.importMemories(text)).rejects.toSatisfy(failsWith(400));
    } finally {
      await close();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "does what it is told on the settings page, and limits how often",
  async () => {
    const models = new ScriptedModel((run) =>
      run === 1
        ? [
            [
              {
                tool: "update_memory",
                input: {
                  remember: [{ text: "Prefers short answers", replaces: [] }],
                  forget: [],
                  reply: "I’ll keep answers short.",
                },
              },
            ],
          ]
        : run === 2
          ? [[{ stop: "MALFORMED_FUNCTION_CALL" }]]
          : [[{ text: "You like short answers." }]],
    );
    const { ada, close } = await setup(models);
    try {
      const answer = await ada.client.askMemory({ message: "Keep answers short" });
      expect(answer).toMatchObject({
        reply: "I’ll keep answers short.",
        enabled: true,
        memories: [{ text: "Prefers short answers" }],
        update: { saved: [answer.memories[0]!.id], forgotten: 0 },
      });
      expect(answer.memories[0]).not.toHaveProperty("taskId");
      await expect(ada.client.askMemory({ message: "Again" })).rejects.toSatisfy(failsWith(502));
      const asked = await ada.client.askMemory({
        message: "What do you know?",
        turns: [{ message: "Keep answers short", reply: answer.reply }],
      });
      expect(asked).toMatchObject({ reply: "You like short answers." });
      expect(asked).not.toHaveProperty("update");

      const more = await Promise.allSettled(
        Array.from({ length: 20 }, () => ada.client.askMemory({ message: "And now?" })),
      );
      const limited = more.filter((one) => one.status === "rejected" && status(one.reason) === 429);
      expect(limited).toHaveLength(3);
    } finally {
      await close();
    }
  },
  30000,
);

import { ApiError } from "@af/client";
import { API_PREFIX, loadEnv, ROUTES, type ModelRegistry } from "@af/core";
import { messageOf, promptOf, ScriptedModel } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { startConversations } from "../src/conversations";
import { newPerson, serve, testDatabase, tokenFor } from "./fixture";

/** A service with two people signed in. */
async function setup(models?: ModelRegistry) {
  const db = await testDatabase();
  const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
  const baseUrl = await serve(db.store, {
    taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    ...(models && { memoryModel: () => models.languageModel("first") }),
  });
  return {
    db,
    env,
    baseUrl,
    ada: await newPerson(db.store, baseUrl, "Ada"),
    eve: await newPerson(db.store, baseUrl, "Eve"),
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
    const { ada, eve, db, env } = await setup();
    const warn = vi.fn();
    onTestFinished(await startConversations(db.store, models, env, warn));
    const chat = async (person: typeof ada, prompt: string) => {
      const { id } = await person.createConversation({
        prompt,
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(async () => expect((await person.getTask(id)).status).toBe("completed"), {
        timeout: 20000,
        interval: 50,
      });
      return id;
    };
    const first = await chat(ada, "I always use pnpm");
    const [memory, ...others] = (await ada.memories()).memories;
    expect(memory).toMatchObject({ text: "Prefers pnpm", taskId: first });
    expect(others).toEqual([]);
    const { events } = await ada.listEvents(first, { limit: 200 });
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
    await ada.setMemoryEnabled(false);
    await chat(ada, "How do I install?");
    const { system, tools } = models.requests.at(-1)!;
    expect(promptOf(models.requests.at(-1)!)).not.toContain("Prefers pnpm");
    expect(system).toContain("turned memory off");
    expect(tools).not.toContainEqual({ name: "update_memory" });
    expect(warn).not.toHaveBeenCalled();
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "lets people read, change, clear and turn off their own memories only",
  async () => {
    const { ada, eve, db, baseUrl } = await setup();
    const { memories } = await ada.changeMemories({
      remember: [{ text: " Prefers\n pnpm " }, { text: "Likes tea" }],
    });
    expect(memories.map(({ text }) => text)).toEqual(["Prefers pnpm", "Likes tea"]);
    const [{ id }] = memories as [(typeof memories)[0]];
    expect(
      (await ada.changeMemories({ remember: [{ text: "Uses npm", replaces: [id] }] })).memories[0],
    ).toMatchObject({ id, text: "Uses npm" });

    await expect(eve.changeMemories({ forget: [id] })).rejects.toSatisfy(failsWith(404));
    expect(await eve.memories()).toEqual({ enabled: true, memories: [] });
    for (const text of ["", "x".repeat(301), "hidden\u200Btext", "password = 'hunter2222'"])
      await expect(ada.changeMemories({ remember: [{ text }] })).rejects.toSatisfy(failsWith(400));
    await expect(ada.changeMemories({})).rejects.toSatisfy(failsWith(400));

    expect(await ada.setMemoryEnabled(false)).toMatchObject({ enabled: false });
    expect((await ada.memories()).memories).toHaveLength(2);
    expect(await ada.clearMemories()).toEqual({ enabled: false, memories: [] });

    const response = await fetch(baseUrl + API_PREFIX + ROUTES.memories, {
      headers: { authorization: "Bearer " + (await tokenFor(db.store, "ada@example.com")) },
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await fetch(baseUrl + API_PREFIX + ROUTES.memories)).status).toBe(401);
    // Without a model there is nobody to ask.
    await expect(ada.askMemory({ message: "Hi" })).rejects.toSatisfy(failsWith(404));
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
    const { ada } = await setup(models);
    const answer = await ada.askMemory({ message: "Keep answers short" });
    expect(answer).toMatchObject({
      reply: "I’ll keep answers short.",
      enabled: true,
      memories: [{ text: "Prefers short answers" }],
      update: { saved: [answer.memories[0]!.id], forgotten: 0 },
    });
    expect(answer.memories[0]).not.toHaveProperty("taskId");
    await expect(ada.askMemory({ message: "Again" })).rejects.toSatisfy(failsWith(502));
    const asked = await ada.askMemory({
      message: "What do you know?",
      turns: [{ message: "Keep answers short", reply: answer.reply }],
    });
    expect(asked).toMatchObject({ reply: "You like short answers." });
    expect(asked).not.toHaveProperty("update");

    const more = await Promise.allSettled(
      Array.from({ length: 20 }, () => ada.askMemory({ message: "And now?" })),
    );
    const limited = more.filter((one) => one.status === "rejected" && status(one.reason) === 429);
    expect(limited).toHaveLength(3);
  },
  30000,
);

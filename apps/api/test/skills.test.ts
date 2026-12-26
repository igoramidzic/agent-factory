import { ApiError, createClient } from "@af/client";
import { API_PREFIX, loadEnv, ROUTES, type FactoryConfig } from "@af/core";
import { promptOf, ScriptedModel } from "@af/core/testing";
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
const skill = {
  name: "summarize",
  description: "Summarize a text for a busy reader.",
  instructions: "Three bullets.\nNo adjectives.",
};

/** An API over a fresh database with two people signed in. */
async function setup() {
  const db = await createTestDatabase();
  await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
  const env = loadEnv({ AF_AVAILABLE_MODELS: "first", AF_DEFAULT_MODEL: "first" });
  const app = await buildApp({
    store: db.store,
    auth: createTokenAuth(db.store),
    taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const [ada, eve] = await Promise.all(
    ["ada", "eve"].map(async (name) => {
      const user = await db.store.findUserByEmail(name + "@example.com");
      const token = generateToken();
      await db.store.createApiToken({ userId: user!.id, name, tokenHash: hashToken(token) });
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

const failsWith = (code: number) => (error: unknown) =>
  error instanceof ApiError && error.status === code;

it.skipIf(!hasTestDatabase)(
  "lets people save, edit and delete their own skills only",
  async () => {
    const { ada, eve, baseUrl, close } = await setup();
    try {
      const saved = await ada.client.saveSkill(skill);
      expect(saved).toMatchObject({ ...skill, version: 1 });
      expect(await ada.client.skill(saved.id)).toEqual(saved);
      const [listed] = await ada.client.skills();
      expect(listed).toMatchObject({ id: saved.id, name: "summarize" });
      expect(listed).not.toHaveProperty("instructions");

      expect(await eve.client.skills()).toEqual([]);
      await expect(eve.client.skill(saved.id)).rejects.toSatisfy(failsWith(404));
      await expect(eve.client.deleteSkill(saved.id)).rejects.toSatisfy(failsWith(404));
      await expect(eve.client.saveSkill({ ...skill, id: saved.id, version: 1 })).rejects.toSatisfy(
        failsWith(404),
      );

      await expect(ada.client.saveSkill(skill)).rejects.toSatisfy(failsWith(409));
      for (const change of [
        { name: "share" },
        { instructions: "Hidden\u200Btext" },
        { instructions: "Log in with password = 'hunter2222'" },
      ])
        await expect(
          ada.client.saveSkill({ ...skill, ...{ name: "other" }, ...change }),
        ).rejects.toSatisfy(failsWith(400));

      const edited = { ...skill, instructions: "Two bullets.", id: saved.id, version: 1 };
      expect(await ada.client.saveSkill(edited)).toMatchObject({ version: 2 });
      await expect(ada.client.saveSkill(edited)).rejects.toSatisfy(failsWith(409));
      expect(await ada.client.deleteSkill(saved.id)).toMatchObject({
        instructions: "Two bullets.",
      });
      expect(await ada.client.skills()).toEqual([]);

      const url = baseUrl + API_PREFIX + ROUTES.skills;
      const response = await fetch(url, { headers: { authorization: "Bearer " + ada.token } });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect((await fetch(url)).status).toBe(401);
    } finally {
      await close();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "works by a skill from the message that names it on, as it is saved now",
  async () => {
    const { ada, eve, db, env, close } = await setup();
    const models = new ScriptedModel(() => [[{ text: "Done." }]]);
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const done = async (person: typeof ada, id: string, turns: number) => {
      await vi.waitFor(
        async () => {
          expect(models.requests).toHaveLength(turns);
          expect((await person.client.getTask(id)).status).toBe("completed");
        },
        { timeout: 20000, interval: 50 },
      );
      return promptOf(models.requests.at(-1)!);
    };
    try {
      const saved = await ada.client.saveSkill(skill);
      const { id } = await ada.client.createConversation({
        prompt: "/summarize this paragraph",
        requestId: crypto.randomUUID(),
      });
      const first = await done(ada, id, 1);
      expect(first).toContain("Skill the message names");
      expect(first).toContain(JSON.stringify(skill.instructions));

      await ada.client.saveSkill({
        ...skill,
        instructions: "One bullet.",
        id: saved.id,
        version: 1,
      });
      await ada.client.sendMessage(id, { text: "Shorter", requestId: crypto.randomUUID() });
      const second = await done(ada, id, 2);
      expect(second).toContain("Skill an earlier message named");
      expect(second).toContain("One bullet.");
      expect(JSON.stringify(models.requests.at(-1))).not.toContain("Three bullets.");
      const { events } = await ada.client.listEvents(id, { limit: 200 });
      expect(JSON.stringify(events)).not.toContain("bullet");
      const { preview } = await ada.client.chatShare(id);
      const { share } = await ada.client.shareChat(id, { through: preview!.through });
      const shared = JSON.stringify(await eve.client.sharedChat(share!.token));
      expect(shared).toContain("/summarize this paragraph");
      expect(shared).not.toContain("bullet");

      await ada.client.deleteSkill(saved.id);
      await ada.client.sendMessage(id, { text: "Again", requestId: crypto.randomUUID() });
      expect(await done(ada, id, 3)).toBe("Again");

      // Someone else's name for it is ordinary text here.
      await ada.client.saveSkill(skill);
      const other = await eve.client.createConversation({
        prompt: "/summarize this paragraph",
        requestId: crypto.randomUUID(),
      });
      expect(await done(eve, other.id, 4)).toBe("/summarize this paragraph");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "gives a skill named while the agent works a turn of its own",
  async () => {
    const { ada, db, env, close } = await setup();
    const step = [{ tool: "read_document", input: { name: "notes.md", version: null, offset: 0 } }];
    // A message that joins the turn starts the script's next run.
    const models = new ScriptedModel((_, run) =>
      run === 1 ? [step] : run === 2 ? [step, [{ text: "Done." }]] : [[{ text: "Summarized." }]],
    );
    let id = "";
    const sent: string[] = [];
    // The running turn looks for new messages. One has just arrived.
    const listMessages = db.store.listMessages.bind(db.store);
    let looks = 0;
    vi.spyOn(db.store, "listMessages").mockImplementation(async (...args) => {
      const text = ++looks === 2 ? "Be brief" : looks === 3 ? "/summarize this too" : undefined;
      if (text) {
        sent.push(text);
        await ada.client.sendMessage(id, { text, requestId: crypto.randomUUID() });
      }
      return listMessages(...args);
    });
    await ada.client.saveSkill(skill);
    ({ id } = await ada.client.createConversation({
      prompt: "Explain this",
      requestId: crypto.randomUUID(),
    }));
    const stop = await startConversations(db.store, models, env, vi.fn());
    try {
      await vi.waitFor(
        async () => {
          expect(sent).toHaveLength(2);
          expect((await ada.client.getTask(id)).status).toBe("completed");
          expect(promptOf(models.requests.at(-1)!)).toContain("Skill the message names");
        },
        { timeout: 20000, interval: 50 },
      );
      // The ordinary message joined the first turn, which never saw the one with the skill.
      expect(models.requests).toHaveLength(4);
      const working = JSON.stringify(models.requests[2]!.messages);
      expect(working).toContain("Be brief");
      expect(working).not.toContain("/summarize");
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "turns Jira on for a skill that works with it only where the message names the skill",
  async () => {
    const { ada, db, env, close } = await setup();
    const models = new ScriptedModel((_, run) =>
      run === 1
        ? [[{ tool: "use_skill", input: { name: "summarize" } }], [{ text: "Done." }]]
        : [[{ text: "Done." }]],
    );
    const access = vi.fn(async () => null);
    const stop = await startConversations(
      db.store,
      models,
      env,
      vi.fn(),
      undefined,
      undefined,
      undefined,
      undefined,
      { access },
    );
    try {
      await ada.client.saveSkill({ ...skill, instructions: "Read @Jira DEV-1 first." });
      const start = async (prompt: string, turns: number) => {
        await ada.client.createConversation({ prompt, requestId: crypto.randomUUID() });
        await vi.waitFor(() => expect(models.requests).toHaveLength(turns), { timeout: 20000 });
      };
      await start("Summarize the ticket", 2);
      expect(JSON.stringify(models.requests[1])).toContain("starting a message with /summarize");
      expect(access).not.toHaveBeenCalled();
      await start("/summarize the ticket", 3);
      expect(promptOf(models.requests[2]!)).toContain("@Jira DEV-1");
      expect(access).toHaveBeenCalled();
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "lets the agent use a skill that fits, and counts it",
  async () => {
    const { ada, eve, db, env, close } = await setup();
    const models = new ScriptedModel((_, run) =>
      run === 1
        ? [[{ tool: "use_skill", input: { name: "summarize" } }], [{ text: "Done." }]]
        : [[{ text: "Done." }]],
    );
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const done = async (person: typeof ada, prompt: string, requests: number) => {
      const { id } = await person.client.createConversation({
        prompt,
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () => {
          expect(models.requests).toHaveLength(requests);
          expect((await person.client.getTask(id)).status).toBe("completed");
        },
        { timeout: 20000, interval: 50 },
      );
      return { id, asked: promptOf(models.requests.at(-1)!) };
    };
    try {
      const saved = await ada.client.saveSkill(skill);
      await ada.client.saveSkill({ ...skill, name: "by-name-only", automatic: false });
      const { id } = await done(ada, "Sum this up for my boss", 2);
      const first = promptOf(models.requests[0]!);
      expect(first).toContain(skill.description);
      expect(first).not.toContain("by-name-only");
      expect(first).not.toContain("Three bullets.");
      expect(JSON.stringify(models.requests[1])).toContain("Three bullets.");
      const { events } = await ada.client.listEvents(id, { limit: 200 });
      expect(events.map(({ payload }) => payload)).toContainEqual(
        expect.objectContaining({ tool: "use_skill", phase: "finished", summary: "summarize" }),
      );
      expect(JSON.stringify(events)).not.toContain("bullets");
      expect(await ada.client.skill(saved.id)).toMatchObject({ uses: 1 });

      // Naming it counts as well, and it is not offered beside itself.
      const named = await done(ada, "/summarize this", 3);
      expect(named.asked).toContain("Skill the message names");
      expect(named.asked).not.toContain("Skills you may use");
      expect(await ada.client.skill(saved.id)).toMatchObject({ uses: 2 });
      expect((await done(eve, "Sum this up", 4)).asked).toBe("Sum this up");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "writes a skill with the agent, which only its owner can see and save",
  async () => {
    const { ada, eve, db, env, close } = await setup();
    const propose = (instructions: string) => ({
      tool: "propose_skill",
      input: { ...skill, instructions, changes: null },
    });
    const models = new ScriptedModel((_, run) =>
      run === 1
        ? [[propose("Three bullets.")], [{ text: "Here is a draft." }]]
        : run === 2
          ? [[propose("One bullet.")], [{ text: "Shorter now." }]]
          : [[{ text: "Done." }]],
    );
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    const done = (id: string, answers: number) =>
      vi.waitFor(
        async () => {
          const { events } = await ada.client.listEvents(id, { limit: 200 });
          expect(events.filter(({ type }) => type === "task.completed")).toHaveLength(answers);
          return events;
        },
        { timeout: 20000, interval: 50 },
      );
    try {
      const { id } = await ada.client.createConversation({
        prompt: "/create-skill that summarizes",
        requestId: crypto.randomUUID(),
      });
      const events = await done(id, 1);
      const [first] = await ada.client.skillDrafts(id);
      expect(first).toMatchObject({ ...skill, instructions: "Three bullets.", status: "pending" });
      expect(JSON.stringify(events)).toContain(first!.id);
      expect(JSON.stringify(events)).not.toContain("bullets");
      expect(await ada.client.skills()).toEqual([]);

      await ada.client.sendMessage(id, { text: "Shorter", requestId: crypto.randomUUID() });
      await done(id, 2);
      expect(JSON.stringify(models.requests[2])).toContain("Three bullets.");
      const drafts = await ada.client.skillDrafts(id);
      expect(drafts.map(({ status }) => status)).toEqual(["replaced", "pending"]);
      const draft = drafts[1]!;

      await expect(eve.client.skillDrafts(id)).rejects.toSatisfy(failsWith(404));
      await expect(
        eve.client.decideSkillDraft(id, { id: draft.id, decision: "dismiss" }),
      ).rejects.toSatisfy(failsWith(404));
      const save = (instructions: string, draftId = draft.id) =>
        ada.client.decideSkillDraft(id, {
          id: draftId,
          decision: "save",
          skill: { ...skill, instructions },
        });
      await expect(save("password = 'hunter2222'")).rejects.toSatisfy(failsWith(400));
      await expect(save("Two bullets.", first!.id)).rejects.toSatisfy(failsWith(409));
      expect(await save("One bullet, no adjectives.")).toMatchObject({ status: "saved" });
      const [saved] = await ada.client.skills();
      expect(await ada.client.skill(saved!.id)).toMatchObject({
        instructions: "One bullet, no adjectives.",
      });

      const said = (await done(id, 2)).filter(({ type }) => type === "draft.confirmed");
      expect(said.map(({ payload }) => payload)).toEqual([
        { skillDraftId: draft.id, text: "Save the skill with my changes." },
      ]);

      await ada.client.sendMessage(id, { text: "Thanks", requestId: crypto.randomUUID() });
      await done(id, 3);
      expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain(
        `saved your draft in the user's skills as /${skill.name}.`,
      );
      expect(promptOf(models.requests.at(-1)!)).toContain("The user saved it.");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop();
      await close();
    }
  },
  60000,
);

import { execFileSync } from "node:child_process";
import { createScmRegistry } from "@af/adapters";
import { ApiError, createClient } from "@af/client";
import { listAllEvents } from "@af/client/browser";
import { loadEnv, publishDraft, type ExecutionUpdate, type FactoryConfig } from "@af/core";
import { createGitFixture, messageOf, promptOf, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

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
const spawn = (name: string, model: string | null) => ({
  tool: "spawn_agent",
  input: {
    name,
    task: `Read the ${name.split(" ")[0]} client and report how it retries, with file paths.`,
    edits: true,
    model,
    effort: null,
  },
});

async function setup(subagents: string) {
  const db = await createTestDatabase();
  await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
  const env = loadEnv({
    AF_CONVERSATION_MAX: "1",
    AF_AVAILABLE_MODELS: "first,second",
    AF_DEFAULT_MODEL: "first",
    AF_CHAT_SUBAGENTS: subagents,
  });
  const app = await buildApp({
    store: db.store,
    auth: createTokenAuth(db.store),
    taskModels: { available: env.AF_AVAILABLE_MODELS, default: "first" },
    maxActiveTasks: 1,
    ...(env.AF_CHAT_SUBAGENTS > 0 && { subagents: env.AF_CHAT_SUBAGENTS }),
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  async function client(name: string) {
    const user = await db.store.findUserByEmail(name + "@example.com");
    const token = generateToken();
    await db.store.createApiToken({ userId: user!.id, name: "test", tokenHash: hashToken(token) });
    return createClient({ baseUrl, token });
  }
  return { db, env, app, owner: await client("ada"), other: await client("eve") };
}

it.skipIf(!hasTestDatabase)(
  "runs sub-agents as chats under their parent, carries their messages and answers once all report",
  async () => {
    const { db, env, app, owner, other } = await setup("3");
    const models = new ScriptedModel((_, r) => {
      const prompt = promptOf(r);
      if (r.system.includes("You are a sub-agent.")) {
        if (prompt.includes("Use the first release"))
          return [[{ text: "Alpha 1 retries thrice." }]];
        if (prompt.includes("Beta")) return [[{ text: "Beta never retries." }]];
        return [
          [{ tool: "message_parent", input: { message: "Which Alpha release?", question: true } }],
          [{ text: "Waiting for the release." }],
        ];
      }
      if (prompt.includes("Alpha 1 retries thrice."))
        return [[{ text: "Alpha retries, Beta does not." }]];
      if (prompt.includes("Which Alpha release?"))
        return [
          [
            {
              tool: "message_agent",
              input: { name: "alpha reader", message: "Use the first release" },
            },
          ],
          [{ text: "Asked Alpha to continue." }],
        ];
      return [
        [spawn("Alpha reader", "second"), spawn("Beta reader", null)],
        [{ text: "Two sub-agents are reading." }],
      ];
    });
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    try {
      expect(await owner.catalog()).toMatchObject({ subagents: 3 });
      const chat = await owner.createConversation({
        prompt: "Compare how Alpha and Beta retry. Use sub-agents, on second for Alpha.",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () =>
          expect(await owner.getTask(chat.id)).toMatchObject({
            status: "completed",
            turns: 3,
            result: null,
          }),
        { timeout: 20000, interval: 100 },
      );
      expect(warn).not.toHaveBeenCalled();

      // Sub-agents hang under their parent in the list, and count toward no personal limit.
      const list = await owner.listTasks({ includeActivity: true });
      expect(list.tasks.map((task) => task.id)).toEqual([chat.id]);
      expect(list.tasks[0]).not.toHaveProperty("agent");
      const [alpha, beta] = [...list.agents!].sort((a, b) => a.agent!.ordinal - b.agent!.ordinal);
      expect(alpha).toMatchObject({
        title: "Alpha reader",
        status: "completed",
        model: "second",
        turns: 2,
        agent: { parentId: chat.id, name: "Alpha reader", ordinal: 0 },
      });
      expect(beta).toMatchObject({
        title: "Beta reader",
        model: "first",
        turns: 1,
        agent: { parentId: chat.id, name: "Beta reader", ordinal: 1 },
      });
      expect((await owner.listTasks({ archived: true })).agents).toBeUndefined();
      const detail = await owner.getTask(chat.id);
      expect(detail.agents).toEqual([
        {
          taskId: alpha!.id,
          name: "Alpha reader",
          ordinal: 0,
          model: "second",
          title: "Alpha reader",
          status: "completed",
        },
        {
          taskId: beta!.id,
          name: "Beta reader",
          ordinal: 1,
          model: "first",
          title: "Beta reader",
          status: "completed",
        },
      ]);
      expect(detail).not.toHaveProperty("parent");
      const child = await owner.getTask(alpha!.id);
      expect(child).toMatchObject({
        parent: { id: chat.id, title: chat.title },
        agent: { name: "Alpha reader" },
      });
      expect(child).not.toHaveProperty("agents");

      // Nobody else sees them.
      for (const id of [chat.id, alpha!.id])
        await expect(other.getTask(id)).rejects.toSatisfy(
          (error) => error instanceof ApiError && error.status === 404,
        );
      expect(await other.listTasks()).toMatchObject({ tasks: [] });
      expect((await other.listTasks()).agents).toBeUndefined();

      // The parent's stream shows each start and every message that came back.
      const events = (await owner.listEvents(chat.id, { limit: 200 })).events;
      expect(
        events
          .filter((e) => e.type === "agent.tool" && e.payload.phase === "finished")
          .map((e) => e.payload),
      ).toMatchObject([
        {
          tool: "spawn_agent",
          isError: false,
          agent: { taskId: alpha!.id, name: "Alpha reader", ordinal: 0, model: "second" },
        },
        { tool: "spawn_agent", isError: false, agent: { taskId: beta!.id, ordinal: 1 } },
        { tool: "message_agent", summary: "Message alpha reader", agent: { taskId: alpha!.id } },
      ]);
      const from = { kind: "agent", taskId: alpha!.id, name: "Alpha reader", ordinal: 0 };
      expect(events.filter((e) => e.type === "user.message").map((e) => e.payload)).toMatchObject([
        { text: "Which Alpha release?", from },
        { text: "Waiting for the release.", from, report: { outcome: "completed", turn: 1 } },
        { text: "Beta never retries.", report: { outcome: "completed", turn: 1 } },
        { text: "Alpha 1 retries thrice.", from, report: { outcome: "completed", turn: 2 } },
      ]);
      expect(events.findLast((e) => e.type === "task.completed")!.payload).toMatchObject({
        summary: "Alpha retries, Beta does not.",
      });
      const inChild = (await owner.listEvents(alpha!.id, { limit: 200 })).events;
      expect(inChild[0]).toMatchObject({
        type: "task.created",
        payload: { from: { kind: "parent", taskId: chat.id } },
      });
      expect(inChild.filter((e) => e.type === "user.message").map((e) => e.payload)).toMatchObject([
        { text: "Use the first release", from: { kind: "parent", taskId: chat.id } },
      ]);
      expect(inChild.filter((e) => e.type === "agent.tool").map((e) => e.payload.summary)).toEqual([
        "Message the main chat",
        "Message the main chat",
      ]);

      // What each model run was told, and by whom.
      const runs = models.starts.map((request) => ({
        model: request.model,
        facts: promptOf(request),
        prompt: messageOf(request),
        tools: request.tools.map((tool) => tool.name),
      }));
      expect(runs.map((run) => run.model)).toEqual([
        "first",
        "second",
        "first",
        "first",
        "second",
        "first",
      ]);
      expect(runs[0]!.tools).toEqual([
        "spawn_agent",
        "message_agent",
        "write_document",
        "edit_document",
        "read_document",
        "update_checklist",
        "update_memory",
      ]);
      expect(runs[1]!.tools).toEqual(["message_parent"]);
      expect(runs[1]!.prompt).toBe(
        "Message from the main agent that started you (not typed by the user):\n" +
          "Read the Alpha client and report how it retries, with file paths.",
      );
      expect(runs[3]!.prompt).toContain(
        'Message from sub-agent "Alpha reader", which needs an answer to continue.',
      );
      expect(runs[3]!.prompt).toContain(
        'Report from sub-agent "Beta reader", which finished its turn.',
      );
      const answered =
        "Message from the main agent that started you (not typed by the user):\n" +
        "Use the first release";
      expect(runs[4]!.prompt).toBe(answered);
      // Its history says only what was said. The question it sent is looked up beside it.
      expect(runs[4]!.facts).toContain('[{"to":"main agent","text":"Which Alpha release?"}]');
      // Each turn starts with the sub-agents the chat has by then.
      expect(runs[0]!.facts).not.toContain("Sub-agents this chat already has");
      expect(runs[3]!.facts).toContain(
        '[{"name":"Alpha reader","status":"done","model":"second"},{"name":"Beta reader","status":"done","model":"first"}]',
      );
      // The sub-agent's history is its own, with the main agent's words labelled.
      expect(await db.store.loadTranscript(alpha!.id)).toMatchObject([
        { role: "user", content: runs[1]!.prompt },
        { role: "assistant" },
        { role: "user", content: answered },
        { role: "assistant", content: "Alpha 1 retries thrice." },
      ]);
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "takes no message for a sub-agent from the requester, only from the chat that started it",
  async () => {
    const { db, env, app, owner } = await setup("3");
    const toAlpha = (message: string) => ({
      tool: "message_agent",
      input: { name: "Alpha adder", message },
    });
    const models = new ScriptedModel((_, r) => {
      const prompt = messageOf(r);
      if (r.system.includes("You are a sub-agent.")) {
        if (prompt.includes("Send 6 to the main agent"))
          return [
            [{ tool: "message_parent", input: { message: "6", question: false } }],
            [{ text: "I sent 6 to the main agent." }],
          ];
        return [[{ text: prompt.includes("Did you") ? "Yes, I sent 6." : "1 + 1 = 2" }]];
      }
      if (prompt.startsWith("Have Alpha send 6"))
        return [[toAlpha("Send 6 to the main agent")], [{ text: "Asked Alpha." }]];
      if (prompt.startsWith("Check with Alpha"))
        return [[toAlpha("Did you send 6?")], [{ text: "Asked Alpha again." }]];
      if (prompt.startsWith("Message from sub-agent")) return [[{ text: "Alpha passed on 6." }]];
      if (prompt.startsWith("Report from sub-agent")) return [[{ text: "The total is 2." }]];
      return [[spawn("Alpha adder", null)], [{ text: "One sub-agent is adding." }]];
    });
    const stop = await startConversations(db.store, models, env, vi.fn());
    const prompts = () => models.starts.map(promptOf);
    /** The sub-agent ended that turn, and the main chat has read its report and is at rest. */
    const settled = (agentId: string, turns: number, report: string) =>
      vi.waitFor(
        async () => {
          expect(await owner.getTask(agentId)).toMatchObject({ status: "completed", turns });
          expect(prompts().some((p) => p.includes("Report from") && p.includes(report))).toBe(true);
          expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed" });
        },
        { timeout: 20000, interval: 50 },
      );
    const chat = await owner.createConversation({
      prompt: "Add 1 + 1 with a sub-agent",
      requestId: crypto.randomUUID(),
    });
    try {
      await vi.waitFor(
        async () =>
          expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed", turns: 2 }),
        { timeout: 20000, interval: 50 },
      );
      const agent = (await owner.listTasks()).agents![0]!;

      // The requester reads a sub-agent's chat, and cannot write in it or beside it.
      const refused = {
        status: 409,
        message: expect.stringContaining("only from the chat") as string,
      };
      await expect(
        owner.sendMessage(agent.id, { text: "Send 6", requestId: crypto.randomUUID() }),
      ).rejects.toMatchObject(refused);
      await expect(
        owner.sendMessage(agent.id, {
          text: "Send 6",
          queue: true,
          requestId: crypto.randomUUID(),
        }),
      ).rejects.toMatchObject(refused);
      const read = await owner.getTask(agent.id);
      expect(read).toMatchObject({ status: "completed", turns: 1 });
      expect(read.sideChatAvailable).toBeUndefined();

      // What it should do next goes through the main chat, whose agent passes it on.
      await owner.sendMessage(chat.id, {
        text: "Have Alpha send 6 to you",
        requestId: crypto.randomUUID(),
      });
      await settled(agent.id, 2, "I sent 6 to the main agent.");

      // The main agent hears what was passed on as that, not as a question to answer.
      const sent = (await owner.listEvents(chat.id, { limit: 200 })).events.filter(
        (e) => e.type === "user.message" && e.payload.text === "6",
      );
      expect(sent.map((e) => e.payload)).toMatchObject([{ note: true, from: { kind: "agent" } }]);
      const heard = prompts().find((p) => p.includes(":\n6"))!;
      expect(heard).toContain("needs no answer");
      expect(heard).not.toContain("needs an answer to continue");

      // Asked about it in a later turn, the sub-agent is told what it sent.
      await owner.sendMessage(chat.id, {
        text: "Check with Alpha that it was sent",
        requestId: crypto.randomUUID(),
      });
      await settled(agent.id, 3, "Yes, I sent 6.");
      expect(prompts().find((p) => p.includes("Did you send 6?"))).toContain(
        '[{"to":"main agent","text":"6"}]',
      );
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  60000,
);

it.skipIf(!hasTestDatabase)(
  "tells the agent why a sub-agent was not started or reached",
  async () => {
    const { db, env, app, owner } = await setup("1");
    const models = new ScriptedModel((_, r) => {
      if (r.system.includes("You are a sub-agent.")) return [[{ text: "Alpha is read." }]];
      if (promptOf(r).includes("Alpha is read.")) return [[{ text: "Alpha only." }]];
      return [
        [
          spawn("Alpha reader", "third"),
          spawn("Alpha reader", null),
          spawn("alpha READER", null),
          spawn("Beta reader", null),
          { tool: "message_agent", input: { name: "Gamma reader", message: "Any news?" } },
        ],
        [{ text: "One sub-agent is reading." }],
      ];
    });
    const stop = await startConversations(db.store, models, env, vi.fn());
    try {
      const chat = await owner.createConversation({
        prompt: "Compare Alpha, Beta and Gamma with sub-agents.",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () =>
          expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed", turns: 2 }),
        { timeout: 20000, interval: 100 },
      );
      expect((await owner.listTasks()).agents).toMatchObject([
        { title: "Alpha reader", agent: { ordinal: 0 } },
      ]);
      const told = (await owner.listEvents(chat.id, { limit: 200 })).events
        .filter((e) => e.type === "agent.tool" && e.payload.phase === "finished")
        .map((e) => e.payload);
      expect(told).toMatchObject([
        { tool: "spawn_agent", isError: true },
        { tool: "spawn_agent", isError: false, agent: { name: "Alpha reader" } },
        { tool: "spawn_agent", isError: true },
        { tool: "spawn_agent", isError: true },
        { tool: "message_agent", isError: true },
      ]);
      expect(told.map((payload) => payload.error ?? "")).toEqual([
        "That model is not available",
        "",
        expect.stringContaining('A sub-agent named "Alpha reader" already exists'),
        expect.stringContaining("This chat already has 1 at work, the most it can run at once"),
        "No sub-agent has that name",
      ]);
      // The page shows what went wrong. The agent also reads what to do about it.
      const answers = JSON.stringify(models.requests).replaceAll("\\", "");
      expect(answers).toContain(
        'Use one of these exactly, or null for this chat\'s model: ["first","second"]',
      );
      expect(answers).toContain('Names in use: ["Alpha reader"]');
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase).each([
  ["spawnAgent", spawn("Alpha reader", null)],
  [
    "saveDocument",
    { tool: "write_document", input: { name: "alpha.md", title: "Alpha", content: "# Alpha" } },
  ],
  [
    "learnMemories",
    {
      tool: "update_memory",
      input: { remember: [{ text: "Works on Alpha", replaces: [] }], forget: [] },
    },
  ],
] as const)(
  "does nothing more for a turn the requester has stopped (%s)",
  async (write, call) => {
    const { db, env, app, owner } = await setup("3");
    // The stop lands between the model's call and the write it asks for.
    const original = Reflect.get(db.store, write) as (...input: unknown[]) => Promise<unknown>;
    const store = Object.assign(Object.create(db.store) as typeof db.store, {
      async [write](taskId: string, ...rest: unknown[]) {
        await db.store.requestCancel(taskId);
        return original.call(db.store, taskId, ...rest);
      },
    });
    const models = new ScriptedModel((_, { tools }) =>
      tools.length ? [[call], [{ text: "Done." }]] : [[{ text: "SAVE" }]],
    );
    const stop = await startConversations(store, models, env, vi.fn());
    try {
      const chat = await owner.createConversation({
        prompt: "I work on Alpha. Read it with a sub-agent and write down what it does.",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () => expect((await owner.getTask(chat.id)).status).toBe("cancelled"),
        { timeout: 20000, interval: 100 },
      );
      expect(await owner.getTask(chat.id)).not.toHaveProperty("agents");
      expect(await db.store.listAgents(chat.id)).toEqual([]);
      expect(await db.store.documents.list(chat.id)).toEqual([]);
      const { requesterId } = (await db.store.getTask(chat.id))!;
      expect(await db.store.memories.read(requesterId)).toMatchObject({ memories: [] });
      // The model was not asked to go on after the refused write.
      expect(models.requests.filter(({ tools }) => tools.length)).toHaveLength(1);
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "offers no sub-agents where they are turned off",
  async () => {
    const { db, env, app, owner } = await setup("0");
    const models = new ScriptedModel(() => [[{ text: "Done." }]]);
    const stop = await startConversations(db.store, models, env, vi.fn());
    try {
      expect(await owner.catalog()).not.toHaveProperty("subagents");
      const chat = await owner.createConversation({
        prompt: "Hello",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () => expect((await owner.getTask(chat.id)).status).toBe("completed"),
        {
          timeout: 10000,
        },
      );
      expect(models.requests[0]!.tools).toEqual([
        { name: "write_document" },
        { name: "edit_document" },
        { name: "read_document" },
        { name: "update_checklist" },
        { name: "update_memory" },
      ]);
      expect(models.requests[0]!.system).not.toContain("sub-agents");
      expect((await owner.listTasks()).agents).toBeUndefined();
      expect(await owner.getTask(chat.id)).not.toHaveProperty("agents");
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "puts what every sub-agent changed into the main chat's one draft and publishes it as asked earlier",
  async () => {
    const db = await createTestDatabase();
    const { store } = db;
    const themes = 'export const themes = [\n  "dark",\n];\n';
    const fixture = await createGitFixture({ "themes.ts": themes });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
      AF_CHAT_SUBAGENTS: "3",
    });
    const repositories = conversationRepositories(store, env);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      storeDraft: store.taskDraft.bind(store),
      citedDraft: store.citedDraft.bind(store),
      subagents: 3,
    });
    let stop: (() => Promise<void>) | undefined;
    try {
      await syncCatalog(
        db.pool,
        {
          ...catalog,
          defaults: { scmProvider: "git" },
          tlas: [
            {
              key: "DEV",
              name: "Dev",
              description: "",
              members: ["ada@example.com"],
              submission: "any-user",
              repos: [
                {
                  name: "sample",
                  slug: fixture.path,
                  aliases: [],
                  description: "",
                  readOnly: false,
                },
              ],
            },
          ],
        },
        { scmProvider: "git" },
      );
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const token = generateToken();
      const user = (await store.findUserByEmail("ada@example.com"))!;
      await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
      const owner = createClient({ baseUrl, token });

      const add = (name: string) => ({
        tool: "edit_files",
        input: {
          edits: [
            { action: "create", path: name + ".css", old_text: null, new_text: `.${name} {}\n` },
            {
              action: "replace",
              path: "themes.ts",
              // Only the main chat's unsaved draft has this line.
              old_text: '  "light",\n',
              new_text: `  "light",\n  "${name}",\n`,
            },
          ],
        },
      });
      const prepare = {
        tool: "edit_files",
        input: {
          edits: [
            { action: "create", path: "base.css", old_text: null, new_text: ":root {}\n" },
            {
              action: "replace",
              path: "themes.ts",
              old_text: '  "dark",\n',
              new_text: '  "dark",\n  "light",\n',
            },
          ],
        },
      };
      const combine = { tool: "combine_changes", input: { names: ["Rose theme", "Mocha theme"] } };
      const both = {
        tool: "edit_files",
        input: {
          edits: [
            {
              action: "replace",
              path: "themes.ts",
              old_text: '  "rose",\n',
              new_text: '  "rose",\n  "mocha",\n',
            },
          ],
        },
      };
      const offer = {
        tool: "offer_publication",
        input: { message: "Add two themes", title: "Add two themes", body: "Adds two themes." },
      };
      const models = new ScriptedModel((_, r) => {
        // Like the real check, it says yes only when it can read the request itself.
        if (r.system.includes("Return exactly PUBLISH"))
          return [
            [{ text: JSON.stringify(r.messages).includes("make an MR") ? "PUBLISH" : "DENY" }],
            [{ text: "Both themes are in." }],
          ];
        // The check starts a new scripted run, which goes on after the starts it allowed.
        if (r.system.startsWith("Classify user intent"))
          return [
            [{ text: "EDIT" }],
            [spawn("Rose theme", null), spawn("Mocha theme", null)],
            [{ text: "Two sub-agents are adding themes." }],
          ];
        const prompt = promptOf(r);
        if (r.system.includes("You are a sub-agent."))
          return [
            [add(prompt.includes("Read the Rose") ? "rose" : "mocha")],
            [{ text: "Added the theme." }],
          ];
        if (prompt.includes("Report from sub-agent"))
          return [
            [combine],
            [combine],
            [both],
            [combine],
            [offer],
            [{ text: "Both themes are in." }],
          ];
        if (prompt === "And make an MR" || prompt === "PR*")
          return [[{ text: "I will once both themes are in." }]];
        return [[prepare]];
      });
      const warn = vi.fn();
      stop = await startConversations(store, models, env, warn, { repositories });
      const { id } = await owner.createConversation({
        prompt: "Add a rose and a mocha theme with two sub-agents",
        repo: "sample",
        baseBranch: "main",
        requestId: crypto.randomUUID(),
      });
      // Stands in for the executor, which replays each private edit and pushes.
      const worker = crypto.randomUUID();
      const settle = (turns: number) =>
        vi.waitFor(
          async () => expect(await owner.getTask(id)).toMatchObject({ status: "completed", turns }),
          { timeout: 10000, interval: 20 },
        );
      const runEdit = async () => {
        const claim = await store.claimWork(worker, 30000, { max: 1, perUser: 1 });
        const { execution: work, publication: push } = claim ?? {};
        if (push)
          await publishDraft(
            {
              authorize: async () => createScmRegistry(env).get("git"),
              update: (change) => store.publicationUpdate(id, worker, push.lease, change),
            },
            push,
            new AbortController().signal,
          );
        if (work) {
          const update = (change: ExecutionUpdate) =>
            store.executionUpdate(work.taskId, worker, work.lease, change);
          for (const phase of ["checkout", "setup"] as const) await update({ phase });
          await update({ phase: "running", actualSha: fixture.head });
          await update({
            phase: "finish",
            captured: work.proposal?.digest,
            result: {
              durationMs: 1,
              exitCode: 0,
              truncated: false,
              warm: false,
              actualSha: fixture.head,
              timing: {},
              stdout: "",
              stderr: "",
            },
          });
        }
        return !!work;
      };
      await vi.waitFor(async () => expect(await runEdit()).toBe(true), { timeout: 10000 });
      await settle(1);
      // Asked while the sub-agents work, and corrected. Their edits wait for the executor.
      for (const [i, text] of ["And make an MR", "PR*"].entries()) {
        await owner.sendMessage(id, { text, requestId: crypto.randomUUID() });
        await settle(i + 2);
      }
      const events = () => listAllEvents(owner, id);
      const answers = async () => (await events()).filter((e) => e.type === "task.completed");
      await vi.waitFor(
        async () => {
          await runEdit();
          expect(await answers()).toHaveLength(4);
        },
        { timeout: 20000, interval: 50 },
      );
      expect(warn).not.toHaveBeenCalled();
      // The report that woke the chat asks for nothing. The earlier request still stands, so the
      // agent pushes before it answers and there is no button to press.
      expect((await answers()).at(-1)!.payload).toMatchObject({ summary: "Both themes are in." });
      expect((await answers()).at(-1)!.payload.publicationOffer).toBeUndefined();
      const { publication } = (await owner.taskChanges(id)).draft!;
      expect(publication).toMatchObject({ phase: "published", answer: "answer-4" });
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: fixture.path, encoding: "utf8" });
      const { commit } = publication!;
      const paths = git("ls-tree", "--name-only", commit!).trim().split("\n");
      expect(Object.fromEntries(paths.map((p) => [p, git("show", commit + ":" + p)]))).toEqual({
        "base.css": ":root {}\n",
        "mocha.css": ".mocha {}\n",
        "rose.css": ".rose {}\n",
        "themes.ts": 'export const themes = [\n  "dark",\n  "light",\n  "rose",\n  "mocha",\n];\n',
      });
      const said = JSON.stringify(models.requests.at(-1)!.messages);
      expect(said).toContain("Write the combined version of each with edit_files");
      expect(said).toContain("Nothing is left to apply.");
    } finally {
      await stop?.();
      await app.close();
      await db.cleanup();
      await fixture.cleanup();
    }
  },
  30000,
);

it.skipIf(!hasTestDatabase)(
  "gives sub-agents the skills of the chat's owner, and the one the chat works by",
  async () => {
    const { db, env, app, owner } = await setup("3");
    const models = new ScriptedModel((_, r) => {
      if (r.system.includes("You are a sub-agent."))
        return [
          [{ tool: "use_skill", input: { name: "read-client" } }],
          [{ text: "Alpha retries thrice." }],
        ];
      if (promptOf(r).includes("Report from sub-agent")) return [[{ text: "Alpha retries." }]];
      return [[spawn("Alpha reader", null)], [{ text: "One sub-agent is reading." }]];
    });
    const warn = vi.fn();
    const stop = await startConversations(db.store, models, env, warn);
    try {
      const write = (name: string, automatic: boolean) =>
        owner.saveSkill({
          name,
          automatic,
          description: `When to ${name}.`,
          instructions: `Steps to ${name}.`,
        });
      const used = await write("read-client", false);
      await write("review", true);
      await write("deploy", false);
      const chat = await owner.createConversation({
        prompt: "/read-client for Alpha, with a sub-agent",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(
        async () =>
          expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed", turns: 2 }),
        { timeout: 20000, interval: 100 },
      );
      expect(models.requests[0]!.system).toContain("Sub-agents have the same skills");
      const child = models.requests.filter((r) => r.system.includes("You are a sub-agent."));
      const brief = promptOf(child[0]!);
      expect(brief).toContain("When to read-client.");
      expect(brief).toContain("When to review.");
      expect(brief).not.toContain("deploy");
      expect(brief).not.toContain("Steps to");
      expect(child[0]!.system).not.toContain("Sub-agents have the same skills");
      expect(JSON.stringify(child[1])).toContain("Steps to read-client.");
      // The message that named it, and the sub-agent's own turn.
      expect(await owner.skill(used.id)).toMatchObject({ uses: 2 });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop();
      await app.close();
      await db.cleanup();
    }
  },
  30000,
);

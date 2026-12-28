import {
  loadEnv,
  publishDraft,
  setTracer,
  type Env,
  type ExecutionResult,
  type ModelRegistry,
} from "@af/core";
import { createScmRegistry } from "@af/adapters";
import { createGitFixture, ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { createModelRegistry } from "@af/models";
import { tracedModel } from "@af/models/traced";
import { startTracing } from "@af/tracing";
import { fakeBraintrust, type StoredRow } from "@af/tracing/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";
import { createSideChats } from "../src/side-chats";
import { signIn } from "./fixture";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  setTracer(null);
});

const newId = () => crypto.randomUUID();
const check: ScriptedTurn = [
  { tool: "run_command", input: { command: "npm test", cwd: ".", timeoutSeconds: 10 } },
];
const edit: ScriptedTurn = [
  {
    tool: "edit_files",
    input: {
      edits: [{ action: "replace", path: "auth.ts", old_text: "false", new_text: "true" }],
    },
  },
];

/** A service that records in a Braintrust of its own, with one repository and its owner. */
async function setup(settings: Partial<Env> = {}) {
  const braintrust = await fakeBraintrust();
  cleanup.push(() => braintrust.close());
  const db = await createTestDatabase();
  cleanup.push(() => db.cleanup());
  const { store, pool } = db;
  const fixture = await createGitFixture({ "auth.ts": "export const valid = false;\n" });
  cleanup.push(() => fixture.cleanup());
  const email = "ada@example.com";
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "git" },
      users: [{ name: "Ada", email, admin: false, scm: {} }],
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          description: "",
          members: [email],
          submission: "members",
          repos: [
            { name: "app", slug: fixture.path, aliases: [], description: "", readOnly: false },
          ],
        },
      ],
    },
    { scmProvider: "git" },
  );
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_GITLAB_ENABLED: "false",
    AF_GITHUB_ENABLED: "false",
    AF_AUTHOR_MODEL: "author",
  });
  const script: (ScriptedTurn | Error)[] = [];
  /** Up to the next call that is checked first. The check is a run of its own, and goes on with the rest. */
  const upToCheck = () => {
    const at = script.findIndex(
      (turn) =>
        Array.isArray(turn) &&
        turn.some((part) => "tool" in part && /edit_files|publication/.test(part.tool)),
    );
    return script.splice(0, at < 0 ? script.length : at + 1) as ScriptedTurn[];
  };
  const scripted = new ScriptedModel((_, request) => {
    if (request.system.startsWith("Classify user intent"))
      return [
        [{ text: request.system.includes("Return exactly PUBLISH") ? "PUBLISH" : "EDIT" }],
        ...upToCheck(),
      ];
    if (script[0] instanceof Error) throw script.shift() as Error;
    return upToCheck();
  });
  const models: ModelRegistry = {
    languageModel: (name) => tracedModel(scripted.languageModel(name)),
  };
  const provider = createModelRegistry(
    loadEnv({ AF_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test" }),
    {
      fetch: async () =>
        Response.json({
          id: "m",
          type: "message",
          role: "assistant",
          model: "title",
          content: [{ type: "text", text: "Validity of auth" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    },
  );
  const repositories = conversationRepositories(store, env);
  const app = await buildApp({
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: ["git"] },
    privateRepositories: repositories,
    storeDraft: store.taskDraft.bind(store),
    sideChats: createSideChats(store, models, env),
    memoryModel: () => models.languageModel("memory"),
    titleModel: async () => provider.languageModel("title"),
  });
  cleanup.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const ada = await signIn(store, baseUrl, email);

  /** One process of the service. Stopping it sends what it has recorded. */
  const start = async () => {
    const tracing = startTracing(
      {
        AF_BRAINTRUST_PROJECT: "factory",
        AF_BRAINTRUST_CONTENT: false,
        BRAINTRUST_API_KEY: "key",
        BRAINTRUST_API_URL: braintrust.url,
        BRAINTRUST_ORG_NAME: undefined,
        ...settings,
      },
      "chats",
      () => undefined,
    );
    const stop = await startConversations(store, models, env, () => undefined, { repositories });
    let stopped = false;
    const end = async () => {
      if (stopped) return;
      stopped = true;
      await stop();
      await tracing.stop();
    };
    cleanup.push(end);
    return end;
  };

  const create = (prompt: string, ...turns: (ScriptedTurn | Error)[]) => {
    script.push(...turns);
    return ada.createConversation({ prompt, repo: "app", requestId: newId() });
  };
  const settled = (id: string, status = "completed") =>
    vi.waitFor(async () => expect((await ada.getTask(id)).status).toBe(status), { timeout: 8000 });
  const claim = (worker: string) =>
    vi.waitFor(
      async () => {
        const found = await store.claimWork(worker, 30_000, { max: 1, perUser: 1 });
        if (!found) throw new Error("Nothing waits");
        return found;
      },
      { timeout: 8000 },
    );
  /** Stands in for the box. */
  const run = async (id: string, result: Partial<ExecutionResult> = {}) => {
    const worker = newId();
    const work = (await claim(worker)).execution!;
    const actualSha = work.revision.sha;
    for (const update of [
      { phase: "checkout" } as const,
      { phase: "running", actualSha } as const,
      {
        phase: "finish",
        captured: work.proposal?.digest,
        result: {
          durationMs: 1500,
          exitCode: 0,
          truncated: false,
          warm: false,
          actualSha,
          timing: {},
          stdout: "",
          stderr: "",
          ...result,
        },
      } as const,
    ])
      expect(await store.executionUpdate(id, worker, work.lease, update)).toBe("ok");
  };
  /** Stands in for the part of the service that pushes. */
  const publish = async (id: string) => {
    const host = createScmRegistry(env).get("git");
    for (let phase = "queued"; phase === "queued";) {
      const worker = newId();
      const work = (await claim(worker)).publication!;
      await publishDraft(
        {
          authorize: () => Promise.resolve(host),
          update: (change) => store.publicationUpdate(id, worker, work.lease, change),
        },
        work,
        new AbortController().signal,
      );
      phase = (await ada.taskChanges(id)).draft!.publication!.phase;
    }
  };
  const named = (name: string) =>
    braintrust.rows().filter(({ span_attributes }) => span_attributes.name === name);
  return { braintrust, store, ada, email, start, create, settled, run, publish, named, script };
}

const sent = (rows: StoredRow[]) => JSON.stringify(rows);

describe.skipIf(!hasTestDatabase)("traces of chats", { timeout: 30_000 }, () => {
  it("keeps a turn together over an edit, a command and a push, without anyone's words", async () => {
    const f = await setup();
    const { ada, create, settled, run, publish, named, braintrust } = f;
    let stop = await f.start();
    const offer = { message: "Fix validity", title: "Fix validity", body: "It was wrong." };
    const chat = await create(
      "Make auth.ts valid, run the tests, then push it",
      edit,
      check,
      [{ tool: "offer_publication", input: offer }],
      [{ text: "All of that is done." }],
    );
    await run(chat.id);
    await run(chat.id, { exitCode: 1, stdout: "1 test failed", durationMs: 2500 });
    await publish(chat.id);
    await settled(chat.id);
    await stop();

    const [turn, ...others] = named("Chat turn");
    expect(others).toEqual([]);
    const user = await f.store.findUserByEmail(f.email);
    expect(turn).toMatchObject({
      metadata: {
        service: "chats",
        chat: chat.id,
        turn: 1,
        user: user!.id,
        repository: "DEV/app",
        model: "author",
        outcome: "answered",
      },
      error: null,
    });
    const [title] = named("Name a chat");
    expect(title).toMatchObject({ metadata: { chat: chat.id, usable: true }, error: null });
    const all = braintrust.rows();
    const rows = all.filter(({ root_span_id }) => root_span_id !== title!.span_id);
    for (const row of rows) expect(row.root_span_id).toBe(turn!.span_id);
    const ids = new Set(rows.map(({ span_id }) => span_id));
    for (const { span_parents = [] } of rows)
      expect(span_parents.every((id) => ids.has(id))).toBe(true);
    expect(named("author").length).toBeGreaterThanOrEqual(4);
    for (const { metrics, span_attributes } of named("author")) {
      expect(span_attributes.type).toBe("llm");
      expect(metrics).toMatchObject({ prompt_tokens: 10, completion_tokens: 5, tokens: 15 });
    }
    // Tokens are counted once, where they were used.
    expect(turn!.metrics).not.toHaveProperty("tokens");
    expect(named("edit_files")).toMatchObject([{ metadata: { exit_code: 0 } }]);
    const [command] = named("run_command");
    expect(command).toMatchObject({
      span_parents: [turn!.span_id],
      metadata: { exit_code: 1, truncated: false },
      metrics: { run_seconds: 2.5 },
    });
    expect(command!.error).toBeUndefined();
    expect(command!.metrics!.end).toBeGreaterThan(command!.metrics!.start!);
    expect(named("offer_publication")).toMatchObject([{ metadata: { phase: "published" } }]);
    expect(sent(all)).not.toMatch(
      /Make auth|npm test|1 test failed|All of that|It was wrong|Validity of|ada@/i,
    );

    // What the person thinks of it, once it is over.
    stop = await f.start();
    const { events } = await ada.listEvents(chat.id);
    const { seq } = events.findLast(({ type }) => type === "task.completed")!;
    const details = "It took two tries.";
    await ada.saveFeedback(chat.id, { seq, rating: "bad", reasons: ["speed"], details });
    await ada.saveFeedback(chat.id, { seq: null, rating: "fine" });
    await stop();
    expect(named("Chat turn")).toMatchObject([
      {
        scores: { "Response rating": 0 },
        metadata: { outcome: "answered", feedback_reasons: "speed" },
      },
    ]);
    expect(named("Chat feedback")).toMatchObject([{ scores: { "Chat rating": 0.5 } }]);
    expect(sent(braintrust.rows())).not.toContain("two tries");

    stop = await f.start();
    await ada.saveFeedback(chat.id, { seq, rating: null });
    await stop();
    expect(named("Chat turn")).toMatchObject([
      { scores: { "Response rating": null }, metadata: { feedback_reasons: null } },
    ]);
  });

  it("goes on with the same turn after a restart", async () => {
    const f = await setup();
    const stop = await f.start();
    const chat = await f.create("Run the tests", check);
    await vi.waitFor(async () => expect((await f.ada.getTask(chat.id)).status).toBe("queued"));
    await vi.waitFor(async () => {
      const { events } = await f.ada.listEvents(chat.id);
      expect(events.some(({ type }) => type === "execution")).toBe(true);
    });
    await stop();
    expect(f.named("Chat turn")).toMatchObject([{ metadata: { outcome: "waiting" } }]);
    const began = f.named("Chat turn")[0]!.metrics!.start;
    expect(f.named("run_command")).toHaveLength(1);

    const again = await f.start();
    await f.run(chat.id, { failure: "timeout", exitCode: null, durationMs: null });
    f.script.push([{ text: "They take too long." }]);
    await f.settled(chat.id);
    await again();
    expect(f.named("Chat turn")).toMatchObject([
      { metadata: { outcome: "answered" }, metrics: { start: began } },
    ]);
    expect(f.named("run_command")).toMatchObject([
      { error: "command_timeout", metadata: { exit_code: null } },
    ]);
  });

  it("sends the words too where the deployment wants that, but nobody's memories", async () => {
    const f = await setup({ AF_BRAINTRUST_CONTENT: true });
    const stop = await f.start();
    const chat = await f.create("Is auth.ts valid?", [{ text: "It is not." }]);
    await f.settled(chat.id);
    f.script.push([{ text: "Because of line 1." }]);
    await f.ada.askSideChat(chat.id, { chatId: newId(), id: newId(), after: 0, question: "Why?" });
    f.script.push([{ text: "You like tea." }]);
    await f.ada.askMemory({ message: "What do I like?", turns: [] });
    await stop();

    expect(f.named("Chat turn")).toMatchObject([
      { input: "Is auth.ts valid?", output: "It is not." },
    ]);
    const [side] = f.named("Side chat");
    expect(side).toMatchObject({
      input: "Why?",
      output: "Because of line 1.",
      metadata: { chat: chat.id, model: "author", kind: "answer" },
    });
    expect(f.named("Name a chat")).toMatchObject([
      { input: expect.stringContaining("Is auth.ts valid?") as string, output: "Validity of auth" },
    ]);
    const answers = f.named("author");
    expect(answers.map(({ root_span_id }) => root_span_id)).toEqual([
      f.named("Chat turn")[0]!.span_id,
      side!.span_id,
    ]);
    expect(answers[0]).toMatchObject({
      output: [{ finish_reason: "stop", message: { role: "assistant", content: "It is not." } }],
    });
    const [memory] = f.named("Memory settings");
    expect(memory).toMatchObject({ metadata: { changed: false } });
    expect(f.named("memory")).toMatchObject([{ span_parents: [memory!.span_id] }]);
    expect(sent(f.braintrust.rows())).not.toMatch(/What do I like|You like tea/);
  });

  it("says why a turn failed, and answers although Braintrust is down", async () => {
    const f = await setup();
    const stop = await f.start();
    const chat = await f.create("Is it valid?", new Error("Your prompt was: Is it valid?"));
    await f.settled(chat.id, "failed");
    await stop();
    expect(f.named("Chat turn")).toMatchObject([
      { error: "model_request_failed", metadata: { outcome: "failed" } },
    ]);
    expect(sent(f.braintrust.rows())).not.toContain("Is it valid");

    f.braintrust.refuse = () => ({ status: 500 });
    await f.start();
    const next = await f.create("Is it valid now?", [{ text: "Yes." }]);
    await f.settled(next.id);
  });
});

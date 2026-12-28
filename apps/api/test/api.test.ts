import type { AddressInfo } from "node:net";
import { createAccountClient, ApiError, createClient, type AgentFactoryClient } from "@af/client";
import {
  initialState,
  loadEnv,
  taskUpdateSchema,
  type EventDto,
  type FactoryConfig,
  type ChatTurn,
} from "@af/core";
import { syncCatalog } from "@af/db";
import { createModelRegistry } from "@af/models";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import type { FastifyInstance } from "fastify";
import { promptOf, ScriptedModel } from "@af/core/testing";
import { startConversations } from "../src/conversations";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGitHubConnect } from "../src/github";
import { buildApp } from "../src/app";
import { titleOptions } from "../src/bootstrap";
import {
  createAuthProvider,
  createLocalAuth,
  createTokenAuth,
  generateToken,
  hashToken,
} from "../src/auth";

const catalog: FactoryConfig = {
  version: 1,
  defaults: { scmProvider: "gitlab" },
  users: [
    { email: "ada@example.com", name: "Ada", admin: false, scm: { gitlab: "ada" } },
    { email: "eve@example.com", name: "Eve", admin: false, scm: {} },
    { email: "root@example.com", name: "Root", admin: true, scm: {} },
  ],
  tlas: [
    {
      key: "PAY",
      name: "Payments",
      description: "Money in and out",
      submission: "members",
      members: ["ada@example.com"],
      repos: [
        {
          name: "ledger",
          slug: "acme/ledger",
          description: "",
          aliases: ["books"],
          readOnly: false,
        },
      ],
    },
    {
      key: "OPS",
      name: "Operations",
      description: "",
      submission: "members",
      members: [],
      repos: [
        { name: "runbooks", slug: "acme/runbooks", description: "", aliases: [], readOnly: false },
      ],
    },
  ],
};

async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected the request to fail");
}

/** Reads a streaming body until `marker` has arrived. */
async function readUntil(response: Response, marker: string): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
    if (text.includes(marker)) break;
  }
  return text;
}

describe.skipIf(!hasTestDatabase)("public API", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let baseUrl: string;
  let ada: AgentFactoryClient;
  let eve: AgentFactoryClient;
  let root: AgentFactoryClient;
  let adaToken: string;

  async function clientFor(email: string): Promise<{ client: AgentFactoryClient; token: string }> {
    const user = await db.store.findUserByEmail(email);
    const token = generateToken();
    await db.store.createApiToken({ userId: user!.id, name: "test", tokenHash: hashToken(token) });
    return { client: createClient({ baseUrl, token }), token };
  }

  /** Starts the turn of one chat. A claim would take the oldest, which other tests left. */
  async function run(id: string) {
    await db.pool.query(
      "UPDATE tasks SET status='running',locked_by='conversation:test',lease_expires_at=now()+interval '1 minute' WHERE id=$1",
      [id],
    );
  }

  /** Ends that turn with an answer to every message there is. False if it was cancelled. */
  async function finish(id: string) {
    return db.store.writeConversation(id, "conversation:test", {
      kind: "complete",
      through: (await db.store.listMessages(id, 0)).at(-1)?.seq ?? 0,
      text: "Done.",
      messages: [],
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
    });
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    app = await buildApp({
      store: db.store,
      auth: createAuthProvider("token", db.store),
      github: createGitHubConnect(db.store),
      pingIntervalMs: 200,
      gitlabUrl: "https://gitlab.example.test/code/",
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    ({ client: ada, token: adaToken } = await clientFor("ada@example.com"));
    ({ client: eve } = await clientFor("eve@example.com"));
    ({ client: root } = await clientFor("root@example.com"));
  });

  afterAll(async () => {
    await app.close();
    await db.cleanup();
  });

  it("never exposes a machine GitHub login to token users", async () => {
    expect(await status(ada.githubStatus())).toBe(404);
    expect(await status(eve.addGitHubRepo("me/repo"))).toBe(404);
  });

  it("always serves the chat workspace and retires automatic MR tasks", async () => {
    expect(await ada.catalog()).toMatchObject({
      conversationsAvailable: true,
      chatWorkspace: true,
      chatModes: true,
    });
    expect(await ada.projects()).toEqual([]);
    for (const path of ["suggestions", "suggestions/automation", "suggestions/threads"]) {
      const response = await fetch(`${baseUrl}/v1/${path}`, {
        headers: { authorization: `Bearer ${adaToken}` },
      });
      expect(response.status).toBe(404);
    }
  });

  it("answers health checks without credentials and nothing else", async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(await health.json()).toEqual({ ok: true });

    const anonymous = await fetch(`${baseUrl}/v1/me`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ error: { code: "unauthorized" } });

    const forged = createClient({ baseUrl, token: generateToken() });
    expect(await status(forged.me())).toBe(401);
    const malformed = await fetch(`${baseUrl}/v1/tasks`, {
      headers: { authorization: "Basic abc" },
    });
    expect(malformed.status).toBe(401);
  });

  it("identifies the caller from the token, and stops when the token is revoked", async () => {
    expect((await ada.me()).user).toMatchObject({ email: "ada@example.com", isAdmin: false });
    const { client: temporary } = await clientFor("root@example.com");
    expect((await temporary.me()).user).toMatchObject({ email: "root@example.com", isAdmin: true });
    const user = await db.store.findUserByEmail("root@example.com");
    await db.store.revokeApiTokens(user!.id);
    expect(await status(temporary.me())).toBe(401);
    ({ client: root } = await clientFor("root@example.com"));
  });

  it("counts only the caller's tokens, including only new usage on pipeline follow-ups", async () => {
    const task = await ada.createTask({ repo: "ledger", prompt: "Daily totals" });
    try {
      for (const [turn, inputTokens] of [10, 30, 7, 7].entries()) {
        await db.addEvent(task.id, "task.completed", {
          turn: turn + 1,
          ...(turn < 2 ? { result: {} } : {}),
          usage: { inputTokens, outputTokens: 2, cachedInputTokens: 5 },
        });
      }
      const account = createAccountClient({ baseUrl, token: adaToken });
      expect(await account.tokenUsage("Etc/UTC")).toEqual([
        { day: new Date().toISOString().slice(0, 10), tokens: 50 },
      ]);
      const other = await clientFor("eve@example.com");
      expect(await createAccountClient({ baseUrl, token: other.token }).tokenUsage("UTC")).toEqual(
        [],
      );
      expect(await status(account.tokenUsage("invalid"))).toBe(400);
    } finally {
      await db.pool.query("DELETE FROM tasks WHERE id=$1", [task.id]);
    }
  });

  it("shows what a task has changed and against which branch, to those who may see it", async () => {
    const task = await ada.createTask({ prompt: "Round up", repo: "ledger" });
    expect(await ada.taskChanges(task.id)).toEqual({
      baseBranch: null,
      baseSha: null,
      branch: null,
      files: [],
    });

    // A task from before chats keeps its changes in a checkpoint.
    await db.setTask(task.id, {
      status: "completed",
      options: {},
      state: { ...initialState(), baseBranch: "main", baseSha: "a".repeat(40) },
    });
    const diff = "@@ -1 +1,2 @@\n-old\n+new\n+newer";
    const patch = `diff --git a/src/x.ts b/src/x.ts\nindex 1..2 100644\n--- a/src/x.ts\n+++ b/src/x.ts\n${diff}\n`;
    await db.pool.query(
      "INSERT INTO task_checkpoints (task_id, base_sha, patch) VALUES ($1, $2, $3)",
      [task.id, "a".repeat(40), patch],
    );
    const changes = {
      baseBranch: "main",
      baseSha: "a".repeat(40),
      branch: null,
      files: [
        {
          path: "src/x.ts",
          oldPath: null,
          status: "modified",
          binary: false,
          additions: 2,
          deletions: 1,
          diff,
        },
      ],
    };
    expect(await ada.taskChanges(task.id)).toEqual(changes);
    expect(await status(eve.taskChanges(task.id))).toBe(404);

    await db.setTask(task.id, {
      result: { kind: "branch", branch: "codi-boxes/round-up", commit: "b".repeat(40), url: null },
    });
    expect((await ada.taskChanges(task.id)).branch).toBe("codi-boxes/round-up");
  });

  it("scopes the catalog to the caller's TLAs", async () => {
    expect((await ada.catalog()).tlas.map((tla) => tla.key)).toEqual(["PAY"]);
    expect((await eve.catalog()).tlas).toEqual([]);
    expect((await root.catalog()).tlas.map((tla) => tla.key)).toEqual(["OPS", "PAY"]);
    expect((await ada.catalog()).tlas[0]!.repos[0]).toMatchObject({
      name: "ledger",
      slug: "acme/ledger",
      aliases: ["books"],
      repoUrl: "https://gitlab.example.test/code/acme/ledger",
    });
  });

  it("publishes approved models, pins the default and rejects unlisted selections", async () => {
    const taskModels = { available: ["gemini-a", "claude-b"], default: "claude-b" };
    const service = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels,
    });
    const work = { repo: "books", prompt: "Fix the issue" };
    try {
      const baseUrl = await service.listen({ host: "127.0.0.1", port: 0 });
      const client = createClient({ baseUrl, token: adaToken });
      expect((await client.catalog()).taskModels).toEqual(taskModels);
      expect(await status(ada.createTask({ ...work, model: "gemini-a" }))).toBe(400);
      expect(await status(client.createTask({ ...work, model: "anthropic:unknown" }))).toBe(400);
      const first = await client.createTask(work);
      expect(first.model).toBe("claude-b");
      await client.deleteTask(first.id);
      const request = { ...work, model: "gemini-a", requestId: crypto.randomUUID() };
      const task = await client.createTask(request);
      expect((await client.getTask(task.id)).model).toBe("gemini-a");
      expect((await db.store.getTask(task.id))?.options.model).toBe("gemini-a");
      expect((await client.createTask(request)).id).toBe(task.id);
      expect(await status(client.createTask({ ...request, model: "claude-b" }))).toBe(409);
      expect(await status(client.createTask({ ...request, effort: "high" }))).toBe(409);
      await client.deleteTask(task.id);
      const thorough = await client.createTask({ ...work, model: "gemini-a", effort: "high" });
      expect(thorough.effort).toBe("high");
      expect((await db.store.getTask(thorough.id))?.options).toMatchObject({
        model: "gemini-a",
        effort: "high",
      });
      expect(
        await status(client.createTask({ ...work, effort: "extreme" as unknown as "high" })),
      ).toBe(400);
      await client.deleteTask(thorough.id);
    } finally {
      await service.close();
    }
  });

  it("streams the service title while still queued without blocking creation or exposing it to others", async () => {
    let respond!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_AUTHOR_MODEL: "google:gemini-3-pro",
      GOOGLE_GENERATIVE_AI_API_KEY: "test",
    });
    let calls = 0;
    const models = createModelRegistry(env, {
      fetch: () => {
        calls++;
        return response;
      },
    });
    const service = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      ticketPattern: "#\\d+",
      ...titleOptions(env, db.store, models),
    });
    const abort = new AbortController();
    try {
      const url = await service.listen({ host: "127.0.0.1", port: 0 });
      const client = createClient({ baseUrl: url, token: adaToken });
      const feed = client.streamTaskUpdates(abort.signal)[Symbol.asyncIterator]();
      expect((await feed.next()).value).toEqual({ kind: "sync" });
      const request = {
        requestId: crypto.randomUUID(),
        repo: "books",
        prompt: "#42\nPlease fix the rounding bug.",
      };
      const task = await client.createTask(request);
      expect(task.title).toBe("#42 - Fix the rounding bug");
      expect((await feed.next()).value).toMatchObject({ task: { title: task.title } });
      respond(
        Response.json({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "fix: #42 - round payments correctly." }] },
              finishReason: "STOP",
            },
          ],
        }),
      );
      expect((await feed.next()).value).toMatchObject({
        kind: "upsert",
        task: { id: task.id, status: "queued", title: "#42 - Round payments correctly" },
      });
      expect((await client.createTask(request)).title).toBe("#42 - Round payments correctly");
      expect(calls).toBe(1);
      expect(await status(eve.getTask(task.id))).toBe(404);
      await ada.deleteTask(task.id);
    } finally {
      respond(new Response(null, { status: 503 }));
      abort.abort();
      await service.close();
    }
  });

  it.each(["repository", "general"])(
    "names a new %s chat once even if the first answer finishes before the title",
    async (kind) => {
      let respond!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => {
        respond = resolve;
      });
      const selected = "anthropic:claude-opus-5-5";
      const env = loadEnv({
        AF_AUTHOR_MODEL: "anthropic:claude-sonnet-5-5",
        ANTHROPIC_API_KEY: "test",
      });
      const fetch = vi.fn<typeof globalThis.fetch>(() => response);
      const service = await buildApp({
        store: db.store,
        auth: createTokenAuth(db.store),
        ...(kind === "repository" && { taskModels: { available: [selected], default: selected } }),
        ...titleOptions(env, db.store, createModelRegistry(env, { fetch })),
      });
      try {
        const baseUrl = await service.listen({ host: "127.0.0.1", port: 0 });
        const client = createClient({ baseUrl, token: adaToken });
        const prompt = "How do payment retreis work?";
        const request = {
          ...(kind === "repository" && { repo: "books" }),
          prompt,
          turn: {
            intent: "ask",
            attachment: {
              kind: "files",
              files: [{ kind: "text", name: "notes.md", text: "Private notes" }],
            },
          } satisfies ChatTurn,
          requestId: crypto.randomUUID(),
        };
        const chat = await client.createConversation(request);
        expect(chat.title).toBe("How do payment retreis work");
        expect((await client.createConversation(request)).id).toBe(chat.id);
        const worker = "conversation:titles";
        expect((await db.store.claimConversation(worker, 30_000, 1))?.id).toBe(chat.id);
        await db.store.writeConversation(chat.id, worker, {
          kind: "complete",
          through: 0,
          text: "Each payment has three attempts.",
          messages: [],
          usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        const body = fetch.mock.calls[0]![1]?.body as string;
        const model = kind === "repository" ? "claude-opus-5-5" : "claude-sonnet-5-5";
        expect(JSON.parse(body)).toMatchObject({ model });
        expect(body).toContain(prompt);
        expect(body).not.toContain("Private notes");
        const title = "Explain payment retries";
        respond(
          Response.json({
            id: "msg_title",
            type: "message",
            role: "assistant",
            model,
            content: [{ type: "text", text: title }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 40, output_tokens: 5 },
          }),
        );
        await vi.waitFor(async () =>
          expect(await client.getTask(chat.id)).toMatchObject({
            title,
            prompt,
            status: "completed",
          }),
        );
        expect((await client.listTasks()).tasks.find((t) => t.id === chat.id)?.title).toBe(title);
        expect(await status(eve.getTask(chat.id))).toBe(404);
        await client.deleteTask(chat.id);
      } finally {
        respond(new Response(null, { status: 503 }));
        await service.close();
      }
    },
  );

  it.each(["off", "anthropic:unconfigured"])(
    "keeps the API title with AF_TITLE_MODEL=%s",
    async (AF_TITLE_MODEL) => {
      const env = loadEnv({ AF_PROFILE: "local", AF_TITLE_MODEL });
      const titles = titleOptions(env, db.store, createModelRegistry(env));
      expect(Boolean(titles.titleModel)).toBe(AF_TITLE_MODEL !== "off");
      const service = await buildApp({
        store: db.store,
        auth: createTokenAuth(db.store),
        ...titles,
      });
      const result = await service.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: { authorization: `Bearer ${adaToken}` },
        payload: { repo: "books", prompt: "Please fix rounding." },
      });
      await service.close();
      expect(result.statusCode).toBe(201);
      const id = result.json<{ id: string }>().id;
      expect((await db.store.getTask(id))?.title).toBe("Fix rounding");
      await ada.deleteTask(id);
    },
  );

  it("keeps the service's prompt title when the provider fails before pickup", async () => {
    let calls = 0;
    const env = loadEnv({
      AF_TITLE_MODEL: "google:gemini-3-pro",
      GOOGLE_GENERATIVE_AI_API_KEY: "test",
    });
    const models = createModelRegistry(env, {
      fetch: async () => {
        calls++;
        return new Response("unavailable", { status: 503 });
      },
    });
    const service = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      ...titleOptions(env, db.store, models),
    });
    const result = await service.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${adaToken}` },
      payload: { repo: "books", prompt: "PAY-77\n### Please fix rounding." },
    });
    await service.close();
    expect(result.statusCode).toBe(201);
    expect(calls).toBe(1);
    const task = await db.store.getTask(result.json<{ id: string }>().id);
    expect(task).toMatchObject({ title: "PAY-77 - Fix rounding", status: "queued" });
    await ada.deleteTask(task!.id);
  });

  it("creates, lists and shows a task for its owner only", async () => {
    const created = await ada.createTask({
      prompt: "Fix the rounding bug in PAY/ledger\n\nIt rounds half down.",
      tla: "PAY",
      repo: "ledger",
    });
    expect(created).toMatchObject({
      status: "queued",
      phase: "resolve",
      title: "Fix the rounding bug in PAY/ledger",
      tla: "PAY",
      repo: "ledger",
    });
    const stored = await db.store.getTask(created.id);
    expect(stored!.options).toEqual({ startSource: "manual", workflow: "conversation" });

    expect((await ada.getTask(created.id)).id).toBe(created.id);
    expect((await ada.listTasks()).tasks.map((task) => task.id)).toContain(created.id);

    const read = (path: string) =>
      app.inject({
        url: "/v1/tasks" + path,
        headers: { authorization: `Bearer ${adaToken}` },
      });
    for (const path of ["", `/${created.id}`, `/${created.id}/events`]) {
      const response = await read(path);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
    }
    // This client drops both, but older ones refuse a task without them.
    expect((await read("/" + created.id)).json()).toMatchObject({
      reviewRounds: 0,
      pendingInput: null,
    });

    // Someone else's task looks exactly like a task that does not exist.
    expect(await status(eve.getTask(created.id))).toBe(404);
    expect(await status(eve.listEvents(created.id))).toBe(404);
    expect(await status(eve.cancel(created.id))).toBe(404);
    expect((await eve.listTasks()).tasks).toEqual([]);
    // Being an admin widens the catalog, not access to other people's tasks.
    expect(await status(root.getTask(created.id))).toBe(404);
    const stream = await fetch(`${baseUrl}/v1/tasks/${created.id}/events/stream`, {
      headers: { authorization: `Bearer ${(await clientFor("eve@example.com")).token}` },
    });
    expect(stream.status).toBe(404);
  });

  it("keeps task threads private", async () => {
    const open = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    const abort = new AbortController();
    try {
      await open.listen({ host: "127.0.0.1", port: 0 });
      const at = `http://127.0.0.1:${(open.server.address() as AddressInfo).port}`;
      const as = async (email: string) =>
        createClient({ baseUrl: at, token: (await clientFor(email)).token });
      const [owner, other, admin] = [
        await as("ada@example.com"),
        await as("eve@example.com"),
        await as("root@example.com"),
      ];
      const feed = admin
        .streamTaskUpdates(AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]))
        [Symbol.asyncIterator]();
      expect((await feed.next()).value).toEqual({ kind: "sync" });
      const task = await owner.createTask({ repo: "PAY/ledger", prompt: "Private work" });
      const newer = await owner.createTask({ repo: "PAY/ledger", prompt: "Newer task" });
      await owner.cancel(newer.id);
      const firstPage = { limit: 1, includeActive: true };
      expect(await owner.listTasks(firstPage)).toMatchObject({
        tasks: [{ id: newer.id }],
        olderActive: [{ id: task.id }],
      });
      for (const person of [other, admin]) {
        expect((await person.listTasks(firstPage)).tasks).toEqual([]);
        expect(await status(person.getTask(task.id))).toBe(404);
        expect(await status(person.listEvents(task.id))).toBe(404);
        expect(await status(person.streamEvents(task.id)[Symbol.asyncIterator]().next())).toBe(404);
        expect(await status(person.sendMessage(task.id, { text: "do it my way" }))).toBe(404);
        expect(await status(person.cancel(task.id))).toBe(404);
        expect(await status(person.deleteTask(task.id))).toBe(404);
        expect(await status(person.setArchived(task.id, true))).toBe(404);
        expect(await status(person.renameTask(task.id, "Mine now"))).toBe(404);
      }
      await owner.deleteTask(newer.id);
      // A task can be renamed while it works, without moving in the lists.
      const before = await owner.getTask(task.id);
      expect(await owner.renameTask(task.id, "  Ledger   export ")).toMatchObject({
        title: "Ledger export",
        updatedAt: before.updatedAt,
      });
      expect((await owner.getTask(task.id)).title).toBe("Ledger export");
      for (const title of [" ", "x".repeat(201)])
        expect(await status(owner.renameTask(task.id, title))).toBe(400);
      // Work in progress stays in sight. Once stopped, its owner can put it away.
      expect(await status(owner.setArchived(task.id, true))).toBe(409);
      expect((await owner.cancel(task.id)).status).toBe("cancelled");
      // Searching reaches every chat of one's own, and nobody else's.
      const found = async (person: typeof owner, search: string) =>
        (await person.searchChats(search)).results.map(({ chat }) => chat.id);
      expect((await owner.listTasks({ search: "ledger EXP" })).tasks).toMatchObject([
        { id: task.id },
      ]);
      expect((await other.listTasks({ search: "ledger export" })).tasks).toEqual([]);
      expect(await found(owner, "ledger EXP")).toEqual([task.id]);
      expect(await found(owner, "exports")).toEqual([]);
      expect(await found(other, "ledger export")).toEqual([]);
      expect(await status(owner.searchChats(" "))).toBe(400);
      expect((await owner.searchChats("private")).results).toMatchObject([
        { chat: { id: task.id }, match: { seq: 0, before: "", text: "Private", after: " work" } },
      ]);
      const listed = async (person: typeof owner, archived?: boolean) =>
        (await person.listTasks({ archived })).tasks.map((entry) => entry.id);
      expect((await owner.setArchived(task.id, true)).archivedAt).toEqual(expect.any(String));
      expect(await listed(owner)).not.toContain(task.id);
      expect(await listed(other)).not.toContain(task.id);
      expect(await listed(other, true)).not.toContain(task.id);
      expect(await listed(owner, true)).toEqual([task.id]);
      expect(await found(owner, "private work")).toEqual([task.id]);
      expect(await owner.getTask(task.id)).toMatchObject({ status: "cancelled" });
      // Working on it again brings it back.
      expect((await owner.sendMessage(task.id, { text: "one more thing" })).archivedAt).toBe(
        undefined,
      );
      expect(await listed(owner)).toContain(task.id);
      expect((await owner.cancel(task.id)).status).toBe("cancelled");

      await owner.deleteTask(task.id);
      // The next update must be the subscriber's own, even after another user's deletions.
      const mine = await admin.createTask({ repo: "PAY/ledger", prompt: "My own work" });
      expect((await feed.next()).value).toMatchObject({
        kind: "upsert",
        task: { id: mine.id },
      });
      expect(await listed(admin)).toContain(mine.id);
      await admin.cancel(mine.id);
      await admin.deleteTask(mine.id);
    } finally {
      abort.abort();
      await open.close();
    }
  });

  it("rejects missing, blank, unknown and inaccessible repositories before queuing", async () => {
    for (const repo of [undefined, "", "OPS/runbooks", "PAY/unknown"]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: { authorization: `Bearer ${adaToken}` },
        payload: { prompt: "Fix PAY/ledger", repo },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(await status(eve.createTask({ prompt: "Fix it", repo: "PAY/ledger" }))).toBe(400);
    expect((await eve.listTasks()).tasks).toEqual([]);
  });

  it("pins the selected repo at submission even when the prompt mentions another", async () => {
    const task = await ada.createTask({ repo: "books", prompt: "Compare with OPS/runbooks" });
    expect(await ada.getTask(task.id)).toMatchObject({
      tla: "PAY",
      repo: "ledger",
      repoSlug: "acme/ledger",
      repoUrl: "https://gitlab.example.test/code/acme/ledger",
    });
  });

  it("rejects malformed requests with 400 and unknown ids with 404", async () => {
    expect(await status(ada.createTask({ repo: "PAY/ledger", prompt: "   " }))).toBe(400);
    expect(await status(ada.listTasks({ status: "bogus" }))).toBe(400);
    const badBefore = await fetch(`${baseUrl}/v1/tasks?before=yesterday`, {
      headers: { authorization: `Bearer ${adaToken}` },
    });
    expect(badBefore.status).toBe(400);
    expect(await status(ada.getTask("not-a-uuid"))).toBe(404);
    expect(await status(ada.getTask("00000000-0000-4000-8000-000000000000"))).toBe(404);
    const unknownRoute = await fetch(`${baseUrl}/v1/nope`, {
      headers: { authorization: `Bearer ${adaToken}` },
    });
    expect(unknownRoute.status).toBe(404);
    expect(await unknownRoute.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("refuses a message that asks for what is not there", async () => {
    const { id } = await ada.createTask({ repo: "PAY/ledger", prompt: "Explain rounding" });
    const requestId = crypto.randomUUID();
    for (const [message, code] of [
      [{ turn: { intent: "ask" } }, 400],
      [{ requestId, turn: { intent: "edit" } }, 409],
      [{ requestId, sideChatId: crypto.randomUUID() }, 409],
    ] as const)
      expect(await status(ada.sendMessage(id, { text: "Go on", ...message }))).toBe(code);

    await syncCatalog(
      db.pool,
      { ...catalog, tlas: catalog.tlas.map((tla) => ({ ...tla, members: [] })) },
      { scmProvider: "gitlab" },
    );
    try {
      const turn = { intent: "ask" } as const;
      await expect(ada.sendMessage(id, { text: "Go on", requestId, turn })).rejects.toMatchObject({
        status: 403,
        message: "Repository access is unavailable.",
      });
    } finally {
      await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    }
    expect((await ada.listEvents(id)).events.map(({ type }) => type)).toEqual(["task.created"]);
    await ada.deleteTask(id);
  });

  it("serves the web app for every path that is not the API's", async () => {
    const page = { type: "text/html", cacheControl: "no-cache", body: Buffer.from("<html>") };
    const web = { find: async (path: string) => (path === "/c/1" ? page : null) };
    const both = await buildApp({ store: db.store, auth: createTokenAuth(db.store), web });
    try {
      const shown = await both.inject("/c/1?tab=changes");
      expect([shown.statusCode, shown.body]).toEqual([200, "<html>"]);
      expect(shown.headers).toMatchObject({
        "content-type": "text/html",
        "cache-control": "no-cache",
      });
      for (const [method, url] of [
        ["GET", "/missing.js"],
        ["GET", "/v1/c/1"],
        ["POST", "/c/1"],
      ] as const)
        expect((await both.inject({ method, url })).json()).toMatchObject({
          error: { code: "not_found" },
        });
    } finally {
      await both.close();
    }
  });

  it("says what is wrong with a request it cannot read, and keeps its own failures to itself", async () => {
    const post = (body: string) =>
      fetch(`${baseUrl}/v1/tasks`, {
        method: "POST",
        headers: { authorization: `Bearer ${adaToken}`, "content-type": "application/json" },
        body,
      });
    const broken = await post("{");
    expect(broken.status).toBe(400);
    expect(await broken.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect((await post(JSON.stringify({ prompt: "x".repeat(2 ** 21) }))).status).toBe(413);

    vi.spyOn(db.store, "listTasksForUser").mockRejectedValueOnce(
      new Error('password authentication failed for user "af"'),
    );
    await expect(ada.listTasks()).rejects.toMatchObject({
      status: 500,
      code: "internal",
      message: "Internal error.",
    });
  });

  it("filters and pages the task list", async () => {
    const first = await ada.createTask({ repo: "PAY/ledger", prompt: "paging one" });
    const second = await ada.createTask({ repo: "PAY/ledger", prompt: "paging two" });
    await ada.cancel(second.id);

    const cancelled = await fetch(`${baseUrl}/v1/tasks?status=cancelled,failed`, {
      headers: { authorization: `Bearer ${adaToken}` },
    });
    const cancelledIds = ((await cancelled.json()) as { tasks: { id: string }[] }).tasks.map(
      (t) => t.id,
    );
    expect(cancelledIds).toContain(second.id);
    expect(cancelledIds).not.toContain(first.id);

    const older = await fetch(
      `${baseUrl}/v1/tasks?limit=200&before=${encodeURIComponent(second.createdAt)}`,
      { headers: { authorization: `Bearer ${adaToken}` } },
    );
    const olderIds = ((await older.json()) as { tasks: { id: string }[] }).tasks.map((t) => t.id);
    expect(olderIds).toContain(first.id);
    expect(olderIds).not.toContain(second.id);
  });

  it("keeps a finished task finished when cancellation arrives late", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Check the docs" });
    await run(task.id);
    await finish(task.id);
    expect((await ada.cancel(task.id)).status).toBe("completed");
  });

  it("keeps queued messages out of steering and delivers one ordered follow-up", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Add a flag" });
    const first = { text: "Document it", queue: true, requestId: crypto.randomUUID() };
    expect(await status(eve.sendMessage(task.id, first))).toBe(404);
    await ada.sendMessage(task.id, first);
    await ada.sendMessage(task.id, first);
    await run(task.id);
    await ada.sendMessage(task.id, { text: "Use --dry-run" });
    await ada.sendMessage(task.id, { text: "Include examples", queue: true });
    const messages = await db.store.listMessages(task.id, 0);
    expect(messages).toMatchObject([{ text: "Use --dry-run", steer: true }]);
    expect(
      (await ada.listEvents(task.id)).events.filter((e) => e.type === "message.queued"),
    ).toHaveLength(2);
    await finish(task.id);
    expect((await ada.getTask(task.id)).status).toBe("queued");
    expect(await db.store.listMessages(task.id, messages[0]!.seq)).toMatchObject([
      { text: "Document it\n\nInclude examples", steer: false },
    ]);
    // Once that is answered too, nothing is left to start a turn for.
    await run(task.id);
    await finish(task.id);
    expect((await ada.getTask(task.id)).status).toBe("completed");
  });

  it("edits pending text in place for both steering and ordered delivery", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Review changes" });
    for (const text of ["First", "Same", "Same", "Last"])
      await ada.sendMessage(task.id, { text, queue: true });
    const rows = (await ada.listEvents(task.id)).events.filter((e) => e.type === "message.queued");
    const edit = { seq: rows[1]!.seq, action: "edit" as const, text: "Middle" };
    expect(await status(eve.actOnQueuedMessage(task.id, edit))).toBe(404);
    expect(await status(ada.actOnQueuedMessage(task.id, { ...edit, text: "   " }))).toBe(400);
    await ada.actOnQueuedMessage(task.id, edit);
    await ada.actOnQueuedMessage(task.id, { ...edit, text: "  Revised  " });
    expect(await db.store.listMessages(task.id, 0)).toEqual([]);
    const seq = rows[2]!.seq;
    await ada.actOnQueuedMessage(task.id, { ...edit, seq, text: "Urgent" });
    await ada.actOnQueuedMessage(task.id, { seq, action: "steer" });
    expect(await status(ada.actOnQueuedMessage(task.id, { ...edit, seq }))).toBe(409);
    const sent = await db.store.listMessages(task.id, 0);
    expect(sent).toMatchObject([{ text: "Urgent", steer: true }]);
    await run(task.id);
    await finish(task.id);
    expect(await db.store.listMessages(task.id, sent[0]!.seq)).toMatchObject([
      { text: "First\n\nRevised\n\nLast", steer: false },
    ]);
    expect(await status(ada.actOnQueuedMessage(task.id, edit))).toBe(409);
  });

  it("removes or steers only pending entries and rejects stale actions", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Add a flag" });
    for (const text of ["Omit", "Keep", "Now", "Keep"])
      await ada.sendMessage(task.id, { text, queue: true });
    const queued = (await ada.listEvents(task.id)).events.filter(
      (e) => e.type === "message.queued",
    );
    const remove = { seq: queued[0]!.seq, action: "remove" as const };
    const steer = { seq: queued[2]!.seq, action: "steer" as const };
    expect(await status(eve.actOnQueuedMessage(task.id, remove))).toBe(404);
    await ada.actOnQueuedMessage(task.id, remove);
    expect(await status(ada.actOnQueuedMessage(task.id, { ...remove, action: "steer" }))).toBe(409);
    await ada.actOnQueuedMessage(task.id, steer);
    expect(await status(ada.actOnQueuedMessage(task.id, steer))).toBe(409);
    const messages = await db.store.listMessages(task.id, 0);
    expect(messages).toMatchObject([{ text: "Now", steer: true }]);
    await run(task.id);
    await finish(task.id);
    expect(await db.store.listMessages(task.id, messages[0]!.seq)).toMatchObject([
      { text: "Keep\n\nKeep", steer: false },
    ]);
    expect(await status(ada.actOnQueuedMessage(task.id, { ...steer, seq: queued[1]!.seq }))).toBe(
      409,
    );
  });

  it("takes a message at any time", async () => {
    const task = await ada.createTask({
      repo: "PAY/ledger",
      prompt: "Add a flag to PAY/ledger",
    });
    expect((await db.store.getTask(task.id))!.options).toEqual({
      startSource: "manual",
      workflow: "conversation",
    });
    expect(task.turns).toBe(1);
    expect(task.historyOnly).toBeUndefined();

    // Still queued: the message steers the turn about to start.
    const steered = await ada.sendMessage(task.id, { text: "Call it --dry-run" });
    expect(steered.status).toBe("queued");
    expect(await status(eve.sendMessage(task.id, { text: "not mine" }))).toBe(404);
    expect(await status(ada.sendMessage(task.id, { text: "   " }))).toBe(400);

    await run(task.id);
    await ada.sendMessage(task.id, { text: "Document it" });
    await finish(task.id);
    const requeued = await ada.sendMessage(task.id, { text: "Rename the flag to --dry-run" });
    expect(requeued).toMatchObject({ status: "queued", error: null, finishedAt: null });
    const payloads = (await ada.listEvents(task.id)).events
      .filter((event) => event.type === "user.message")
      .map((event) => event.payload);
    expect(payloads).toEqual([
      { text: "Call it --dry-run", steer: true },
      { text: "Document it", steer: true },
      { text: "Rename the flag to --dry-run" },
    ]);
  });

  it("keeps a task from before chats readable, but takes no more work for it", async () => {
    const { id } = await ada.createTask({ repo: "PAY/ledger", prompt: "Add a flag" });
    await ada.sendMessage(id, { text: "Old pending request", queue: true });
    await db.addEvent(id, "step.started", { step: "implement" });
    const result = { kind: "no_changes", reason: "Already there." };
    await db.setTask(id, { status: "completed", options: {}, result });
    expect((await ada.listTasks()).tasks.map((task) => task.id)).toContain(id);
    const archived = await ada.setArchived(id, true);
    expect(archived).toMatchObject({ status: "completed", historyOnly: true, result });
    const { events } = await ada.listEvents(id);
    expect(events.map((event) => event.type)).toEqual([
      "task.created",
      "message.queued",
      "step.started",
    ]);
    const { seq } = events[1]!;
    for (const write of [
      (person: AgentFactoryClient) => person.sendMessage(id, { text: "Again" }),
      (person: AgentFactoryClient) => person.sendMessage(id, { text: "Later", queue: true }),
      (person: AgentFactoryClient) => person.actOnQueuedMessage(id, { seq, action: "steer" }),
      (person: AgentFactoryClient) =>
        person.actOnQueuedMessage(id, { seq, action: "edit", text: "Replace" }),
    ]) {
      await expect(write(eve)).rejects.toMatchObject({ status: 404 });
      await expect(write(ada)).rejects.toMatchObject({
        status: 409,
        code: "conflict",
        message: "This task is available for history only. Start a new chat to continue.",
      });
    }
    expect(await ada.getTask(id)).toEqual(archived);
    expect((await ada.listEvents(id)).events).toEqual(events);
    await ada.deleteTask(id);
  });

  it("cancels a waiting task and is idempotent about it", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Cancel me" });
    await ada.sendMessage(task.id, { text: "Discard on stop", queue: true });
    expect((await ada.cancel(task.id)).status).toBe("cancelled");
    expect((await ada.cancel(task.id)).status).toBe("cancelled");
    const { events } = await ada.listEvents(task.id);
    expect(events.filter((event) => event.type === "task.cancelled")).toHaveLength(1);
    expect((await ada.sendMessage(task.id, { text: "Resume" })).status).toBe("queued");
    expect(await db.store.listMessages(task.id, 0)).toMatchObject([{ text: "Resume" }]);
  });

  it("accepts follow-ups once cancellation finishes, even with an older worker's flag", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Resume me" });
    await run(task.id);
    expect((await ada.cancel(task.id)).cancelling).toBe(true);
    expect(await status(ada.sendMessage(task.id, { text: "Too soon" }))).toBe(409);

    // Older workers finished cancellation without clearing cancel_requested.
    await db.pool.query(
      "UPDATE tasks SET status = 'cancelled', finished_at = now() WHERE id = $1",
      [task.id],
    );
    expect((await ada.getTask(task.id)).cancelling).toBeUndefined();
    expect(await status(eve.sendMessage(task.id, { text: "Resume" }))).toBe(404);
    const resumed = await ada.sendMessage(task.id, { text: "Continue where you left off." });
    expect(resumed).toMatchObject({ id: task.id, status: "queued", finishedAt: null });
    expect((await db.store.getTask(task.id))?.cancelRequested).toBe(false);
    expect(await db.store.listMessages(task.id, 0)).toMatchObject([
      { text: "Continue where you left off.", steer: false },
    ]);
  });

  it("deletes a task for its owner only, and not while it runs", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Delete me" });
    expect(await status(eve.deleteTask(task.id))).toBe(404);

    await run(task.id);
    expect(await status(ada.deleteTask(task.id))).toBe(409);

    await ada.cancel(task.id);
    expect(await finish(task.id)).toBe(false);
    await ada.deleteTask(task.id);
    expect(await status(ada.getTask(task.id))).toBe(404);
    expect((await ada.listTasks()).tasks.map((t) => t.id)).not.toContain(task.id);
  });

  it("streams the backlog, then live events, and resumes from a cursor", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Stream me" });
    await db.addEvent(task.id, "task.log", { message: "one" });

    const seen: EventDto[] = [];
    const abort = new AbortController();
    const reading = (async () => {
      for await (const event of ada.streamEvents(task.id, { signal: abort.signal })) {
        seen.push(event);
        if (event.type === "task.cancelled") break;
      }
    })();

    await expect.poll(() => seen.length).toBe(2);
    await db.addEvent(task.id, "agent.message", { role: "author", text: "live" });
    await expect.poll(() => seen.length).toBe(3);
    await ada.cancel(task.id);
    await reading;
    abort.abort();

    expect(seen.map((event) => event.type)).toEqual([
      "task.created",
      "task.log",
      "agent.message",
      "task.cancelled",
    ]);
    expect(seen.map((event) => event.seq)).toEqual(
      [...seen.map((e) => e.seq)].sort((a, b) => a - b),
    );
    expect(seen[2]!.payload).toEqual({ role: "author", text: "live" });

    // Reconnect the way a browser EventSource would: Last-Event-ID wins over ?after.
    const resume = new AbortController();
    const response = await fetch(`${baseUrl}/v1/tasks/${task.id}/events/stream?after=0`, {
      headers: { authorization: `Bearer ${adaToken}`, "last-event-id": String(seen[1]!.seq) },
      signal: resume.signal,
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await readUntil(response, "task.cancelled");
    resume.abort();
    expect(text).toContain(`id: ${seen[2]!.seq}\nevent: agent.message\n`);
    expect(text).not.toContain("event: task.log");
    expect(text).not.toContain("event: task.created");
  });

  it("streams only authorized changes, including activity, changes without events and deletion", async () => {
    expect((await fetch(`${baseUrl}/v1/tasks/stream`)).status).toBe(401);
    const abort = new AbortController();
    const feed = ada.streamTaskUpdates(abort.signal)[Symbol.asyncIterator]();
    try {
      expect((await feed.next()).value).toEqual({ kind: "sync" });
      const hidden = await root.createTask({ repo: "PAY/ledger", prompt: "private" });
      await root.deleteTask(hidden.id);
      const task = await ada.createTask({ repo: "PAY/ledger", prompt: "live" });
      expect((await feed.next()).value).toMatchObject({
        kind: "upsert",
        task: { id: task.id, status: "queued" },
      });
      await run(task.id);
      expect((await feed.next()).value).toMatchObject({
        kind: "upsert",
        task: { id: task.id, status: "running" },
      });
      await db.addEvent(task.id, "agent.tool", { tool: "read_file", toolCallId: "omitted" });
      const update = taskUpdateSchema.parse((await feed.next()).value);
      if (update.kind !== "activity") throw new Error("expected row activity");
      expect(update).toMatchObject({
        kind: "activity",
        id: task.id,
        activity: [{ type: "agent.tool", payload: { tool: "read_file" } }],
      });
      expect(JSON.stringify(update)).not.toContain("omitted");
      expect(
        (await ada.listTasks({ includeActivity: true })).tasks.find((t) => t.id === task.id)
          ?.activity,
      ).toEqual(update.activity);
      await db.setTask(task.id, { status: "completed" });
      expect((await feed.next()).value).toMatchObject({
        kind: "upsert",
        task: { status: "completed" },
      });
      const raw = await fetch(`${baseUrl}/v1/tasks/stream`, {
        headers: { authorization: `Bearer ${adaToken}` },
        signal: abort.signal,
      });
      await ada.deleteTask(task.id);
      expect((await feed.next()).value).toEqual({ kind: "deleted", id: task.id });
      // This client drops it, but older ones refuse a deletion that does not say it is theirs.
      expect(await readUntil(raw, "deleted")).toContain(`"id":"${task.id}","mine":true`);
    } finally {
      abort.abort();
    }
  });

  it("requires a fresh sign-in after revoking an open stream's credential", async () => {
    const { client, token } = await clientFor("ada@example.com");
    const task = await client.createTask({ repo: "PAY/ledger", prompt: "Mine" });
    const abort = new AbortController();
    const feed = client.streamTaskUpdates(abort.signal)[Symbol.asyncIterator]();
    const chat = client.streamEvents(task.id, { signal: abort.signal })[Symbol.asyncIterator]();
    try {
      expect((await feed.next()).value).toEqual({ kind: "sync" });
      expect((await chat.next()).value).toMatchObject({ type: "task.created" });
      await db.store.revokeApiToken(hashToken(token));
      await expect(feed.next()).rejects.toMatchObject({ status: 401 });
      await expect(chat.next()).rejects.toMatchObject({ status: 401 });
    } finally {
      abort.abort();
    }
  });

  it("keeps an idle stream alive with pings", async () => {
    const task = await ada.createTask({ repo: "PAY/ledger", prompt: "Idle" });
    const abort = new AbortController();
    const response = await fetch(`${baseUrl}/v1/tasks/${task.id}/events/stream`, {
      headers: { authorization: `Bearer ${adaToken}` },
      signal: abort.signal,
    });
    const text = await readUntil(response, ": ping");
    abort.abort();
    expect(text).toContain(": ping\n\n");
  });
});

describe.skipIf(!hasTestDatabase)("local auth", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let client: AgentFactoryClient;

  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    app = await buildApp({
      store: db.store,
      auth: createAuthProvider("local", db.store, { email: "me@laptop.test", displayName: "Me" }),
      github: createGitHubConnect(db.store, {
        status: async () => ({ login: "me", projects: [] }),
        get: async (slug) => {
          if (slug === "me/failed") throw new Error("private error");
          return {
            slug,
            description: "",
            defaultBranch: "main",
            archived: false,
            canPush: slug !== "me/locked",
          };
        },
      }),
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    // No token at all.
    client = createClient({
      baseUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
    });
  });

  afterAll(async () => {
    await app.close();
    await db.cleanup();
  });

  it("hides disabled providers and refuses direct submissions for saved repositories", async () => {
    const isolated = await buildApp({
      store: db.store,
      auth: createAuthProvider("local", db.store, {
        email: "isolated@laptop.test",
        displayName: "Isolated",
      }),
      gitlabEnabled: false,
      fullstoryOrgId: "o-TEST-na1",
      github: createGitHubConnect(db.store, {
        status: async () => ({ login: "me", projects: [] }),
        get: async () => {
          throw new Error("unexpected discovery");
        },
      }),
    });
    try {
      expect(
        (await isolated.inject({ method: "GET", url: "/v1/catalog?discover=gitlab" })).json(),
      ).toMatchObject({ githubAvailable: true, tlas: [] });
      expect((await isolated.inject({ method: "GET", url: "/v1/me" })).json()).toMatchObject({
        gitlabAvailable: false,
        fullstoryOrgId: "o-TEST-na1",
      });
      expect((await isolated.inject({ method: "GET", url: "/v1/gitlab" })).statusCode).toBe(404);
      expect(
        (
          await isolated.inject({
            method: "POST",
            url: "/v1/tasks",
            payload: { repo: "PAY/ledger", prompt: "Test" },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await isolated.close();
    }
  });

  it("answers using a saved GitHub selection with GitLab disabled and no provider tools", async () => {
    const localDb = await createTestDatabase();
    const lookup = vi.fn(async (slug: string) => ({
      slug,
      description: "",
      defaultBranch: "main",
      archived: false,
      canPush: true,
    }));
    const local = await buildApp({
      store: localDb.store,
      auth: createLocalAuth(localDb.store, { email: "chat@laptop.test", displayName: "Chat" }),
      gitlabEnabled: false,
      github: createGitHubConnect(localDb.store, {
        status: async () => ({ login: "chat", projects: [] }),
        get: lookup,
      }),
    });
    const scripted = new ScriptedModel(() => [[{ text: "Hello" }]]);
    const close = await startConversations(
      localDb.store,
      scripted,
      loadEnv({ AF_PROFILE: "local" }),
      vi.fn(),
    );
    try {
      const api = createClient({ baseUrl: await local.listen({ host: "127.0.0.1", port: 0 }) });
      const ref = await api.addGitHubRepo("chat/test");
      lookup.mockClear();
      const chat = await api.createConversation({
        ...ref,
        prompt: "Hi",
        requestId: crypto.randomUUID(),
      });
      await vi.waitFor(async () => expect((await api.getTask(chat.id)).status).toBe("completed"), {
        timeout: 5000,
      });
      // Sub-agents, documents and memory are all a chat without a repository has.
      expect(scripted.requests[0]?.tools).toEqual([
        { name: "spawn_agent" },
        { name: "message_agent" },
        { name: "write_document" },
        { name: "edit_document" },
        { name: "read_document" },
        { name: "update_checklist" },
        { name: "update_memory" },
      ]);
      expect(lookup).not.toHaveBeenCalled();
      await api.deleteTask(chat.id);
    } finally {
      await close();
      await local.close();
      await localDb.cleanup();
    }
  });

  it("treats every request as the one local user, who may use every TLA", async () => {
    expect((await client.me()).user).toMatchObject({
      email: "me@laptop.test",
      displayName: "Me",
      isAdmin: true,
    });
    expect((await client.catalog()).tlas.map((tla) => tla.key).sort()).toEqual(["OPS", "PAY"]);
    const task = await client.createTask({ repo: "PAY/ledger", prompt: "Local task" });
    expect((await client.listTasks()).tasks.map((entry) => entry.id)).toEqual([task.id]);
    // Created once, not once per request.
    const { rows } = await db.pool.query("SELECT 1 FROM users WHERE email = 'me@laptop.test'");
    expect(rows).toHaveLength(1);
  });

  it("discovers and adds a local GitHub repo without confusing it with a matching GitLab slug", async () => {
    expect((await client.catalog()).githubAvailable).toBe(true);
    expect(await client.githubStatus()).toEqual({ login: "me", projects: [] });
    expect(await status(client.addGitHubRepo("../path"))).toBe(400);
    expect(await status(client.addGitHubRepo("me/locked"))).toBe(403);
    expect(await status(client.addGitHubRepo("me/failed"))).toBe(502);
    const ref = await client.addGitHubRepo("acme/ledger");
    expect(ref).toEqual({ tla: "github", repo: "acme/ledger" });
    expect(await client.addGitHubRepo("acme/ledger")).toEqual(ref);
    const task = await client.createTask({ ...ref, prompt: "GitHub task" });
    expect(task).toMatchObject({ tla: "github", repo: "acme/ledger" });
    expect(
      (
        await app.inject({
          url: "/v1/github",
          headers: { host: "localhost", origin: "https://example.com" },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("answers only requests addressed to this machine, from pages on this machine", async () => {
    const me = (headers: Record<string, string>) =>
      app.inject({ method: "GET", url: "/v1/me", headers }).then((response) => response.statusCode);
    expect(await me({ host: "127.0.0.1:8080" })).toBe(200);
    expect(await me({ host: "localhost:8080", origin: "http://localhost:5173" })).toBe(200);
    expect(await me({ host: "[::1]:8080" })).toBe(200);
    // A page elsewhere that points its own name at 127.0.0.1, or calls across origins.
    expect(await me({ host: "factory.example.com:8080" })).toBe(401);
    expect(await me({ host: "127.0.0.1:8080", origin: "https://example.com" })).toBe(401);
    expect(await me({ host: "127.0.0.1:8080", origin: "null" })).toBe(401);
  });

  it("rejects incomplete auth configuration and retries a failed local identity lookup", async () => {
    expect(() => createAuthProvider("unknown", db.store)).toThrow(/Unknown auth provider/);
    expect(() => createAuthProvider("local", db.store)).toThrow(/local user/);
    const identity = { email: "root@example.com", displayName: "From machine" };
    let lookups = 0;
    const auth = createLocalAuth(
      {
        async findUserByEmail(email) {
          if (++lookups === 1) throw new Error("database starting");
          return db.store.findUserByEmail(email);
        },
        upsertUser: () => {
          throw new Error("must not overwrite an existing admin");
        },
      },
      identity,
    );
    await expect(auth.authenticate({ host: "[invalid" })).resolves.toBeNull();
    await expect(auth.authenticate({})).rejects.toThrow("database starting");
    const [first, second] = await Promise.all([auth.authenticate({}), auth.authenticate({})]);
    expect(first).toMatchObject({ displayName: "Root", isAdmin: true });
    expect(second).toEqual(first);
    expect(lookups).toBe(2);
  });

  it("keeps a catalog user of the same email as written, and makes it an admin", async () => {
    const auth = createLocalAuth(db.store, { email: "ADA@example.com", displayName: "Someone" });
    const principal = await auth.authenticate({});
    expect(principal).toMatchObject({
      email: "ada@example.com",
      displayName: "Ada",
      isAdmin: true,
    });
    expect((await db.store.findUserByEmail("ada@example.com"))!.scmLogins).toEqual({
      gitlab: "ada",
    });
  });
});

describe.skipIf(!hasTestDatabase)("event streams", () => {
  it("ends a stream whose client left while its task was being looked up", async () => {
    const db = await createTestDatabase();
    const user = await db.store.upsertUser({
      email: "gone@example.com",
      displayName: "Gone",
      isAdmin: false,
      scmLogins: {},
    });
    const token = generateToken();
    await db.store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
    const task = await db.store.createTask({
      requesterId: user.id,
      prompt: "p",
      title: "p",
      options: {},
    });
    // A slow lookup, and a count of the reads a live stream makes on every ping.
    let reads = 0;
    const store = new Proxy(db.store, {
      get(target, key) {
        if (key === "getTaskForUser") {
          return async (taskId: string, userId: string) => {
            await new Promise((resolve) => setTimeout(resolve, 300));
            return target.getTaskForUser(taskId, userId);
          };
        }
        if (key === "listEvents") {
          return (taskId: string, after: number, limit: number) => {
            reads += 1;
            return target.listEvents(taskId, after, limit);
          };
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as () => unknown).bind(target) : value;
      },
    });
    const app = await buildApp({ store, auth: createTokenAuth(db.store), pingIntervalMs: 50 });
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      const abort = new AbortController();
      const request = fetch(
        `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1/tasks/${task.id}/events/stream`,
        { headers: { authorization: `Bearer ${token}` }, signal: abort.signal },
      ).catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, 100));
      abort.abort();
      await request;
      await new Promise((resolve) => setTimeout(resolve, 500));
      const settled = reads;
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(reads).toBe(settled);
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
});

describe.skipIf(!hasTestDatabase)("service conversations", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let owner: AgentFactoryClient;
  let other: AgentFactoryClient;
  const prompt = "Explain retries";
  const input = { repo: "ledger", prompt, requestId: crypto.randomUUID() };
  const warn = vi.fn();
  const models = new ScriptedModel((run) => [[{ text: "Answer " }, { text: String(run) }]]);
  const settings = loadEnv({ AF_CONVERSATION_MAX: "1" });
  let stop: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    db = await createTestDatabase();
    await syncCatalog(db.pool, catalog, { scmProvider: "gitlab" });
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      taskModels: { available: ["first", "second"], default: "first" },
      maxActiveTasks: 1,
    });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    async function client(email: string) {
      const user = await db.store.findUserByEmail(email);
      const token = generateToken();
      await db.store.createApiToken({
        userId: user!.id,
        name: "test",
        tokenHash: hashToken(token),
      });
      return createClient({ baseUrl, token });
    }
    owner = await client("ada@example.com");
    other = await client("root@example.com");
  });
  afterAll(async () => {
    await stop?.();
    await app.close();
    await db.cleanup();
  });

  it("switches models at turn boundaries, keeps history and retries a switch only once", async () => {
    const worker = new ScriptedModel((run) => [[{ text: "Reply " + run }]]);
    const { id } = await owner.createConversation({ prompt, requestId: crypto.randomUUID() });
    const follow = {
      text: "Use an example",
      requestId: crypto.randomUUID(),
      turn: { intent: "ask", model: "second", effort: "high" },
    } as const;
    const wait = (turns: number) =>
      vi.waitFor(
        async () => expect(await owner.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 5000 },
      );
    expect(await status(other.sendMessage(id, follow))).toBe(404);
    const queued = { ...follow, queue: true };
    expect(await owner.sendMessage(id, queued)).toMatchObject({ model: "first", turns: 1 });
    await owner.sendMessage(id, queued);
    const remove = {
      ...queued,
      requestId: crypto.randomUUID(),
      turn: { ...follow.turn, model: "first" },
    };
    await owner.sendMessage(id, remove);
    const seq = (await owner.listEvents(id)).events.findLast(
      (e) => e.type === "message.queued",
    )!.seq;
    await owner.actOnQueuedMessage(id, { seq, action: "remove" });
    stop = await startConversations(db.store, worker, settings, warn);
    try {
      await wait(2);
      expect(worker.requests[0]?.model).toBe("first");
      expect(worker.requests[1]).toMatchObject({ model: "second", reasoning: "high" });
      expect(JSON.stringify(worker.requests[1]?.messages)).toContain("Reply 1");
      expect(await owner.getTask(id)).toMatchObject({ model: "second", effort: "high" });
      expect(
        await status(
          owner.sendMessage(id, { ...follow, turn: { ...follow.turn, model: "unknown" } }),
        ),
      ).toBe(400);
      const light = { intent: "ask", effort: "low" } as const;
      await owner.sendMessage(id, { text: "Briefly", turn: light, requestId: crypto.randomUUID() });
      await wait(3);
      expect(worker.requests[2]).toMatchObject({ model: "second", reasoning: "low" });
      const back = {
        ...follow,
        requestId: crypto.randomUUID(),
        turn: { intent: "ask", model: "first" },
      } as const;
      await owner.sendMessage(id, back);
      await owner.sendMessage(id, back);
      expect(await status(owner.sendMessage(id, { ...back, turn: light }))).toBe(409);
      await wait(4);
      expect(worker.requests[3]).toMatchObject({ model: "first", reasoning: "low" });
      const messages = (await owner.listEvents(id)).events.filter((e) => e.type === "user.message");
      expect(messages).toHaveLength(3);
      expect(messages[0]?.payload).toMatchObject({
        previousModel: "first",
        model: "second",
        queuedCount: 1,
      });
      expect(messages[1]?.payload).not.toHaveProperty("previousModel");
      expect(messages[1]?.payload).toMatchObject({ previousEffort: "high", effort: "low" });
      expect(messages[2]?.payload).not.toHaveProperty("previousEffort");
      expect(messages[2]?.payload).toMatchObject({ previousModel: "second", model: "first" });
      await owner.deleteTask(id);
    } finally {
      await stop();
      stop = undefined;
    }
  });

  it("answers soon after a chat that was being written when its turn was claimed", async () => {
    const { id } = await owner.createConversation({ prompt, requestId: crypto.randomUUID() });
    // Holds the chat as a message being saved does.
    const writer = await db.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT 1 FROM tasks WHERE id=$1 FOR UPDATE", [id]);
      const claim = vi.spyOn(db.store, "claimConversation");
      stop = await startConversations(db.store, new ScriptedModel(() => []), settings, warn);
      await vi.waitFor(() => expect(claim).toHaveBeenCalled());
      expect(await claim.mock.results[0]!.value).toBeNull();
      await writer.query("COMMIT");
      // Well before the next scan of the whole queue, five seconds after the first.
      await vi.waitFor(async () => expect((await owner.getTask(id)).status).not.toBe("queued"), {
        timeout: 2500,
      });
    } finally {
      vi.restoreAllMocks();
      writer.release();
      await stop?.();
      stop = undefined;
      await owner.deleteTask(id).catch(() => {});
    }
  });

  it("streams and resumes a private chat with the task quota full", async () => {
    const { store } = db;
    expect(await owner.catalog()).toMatchObject({ conversationsAvailable: true });
    const feed = other.streamTaskUpdates(AbortSignal.timeout(10000))[Symbol.asyncIterator]();
    await feed.next();
    const chat = await owner.createConversation(input);
    expect(chat.workflow).toBe("conversation");
    expect((await owner.createConversation(input)).id).toBe(chat.id);
    const another = { ...input, requestId: crypto.randomUUID() };
    expect(await status(owner.createConversation(another))).toBe(429);
    expect(await status(other.getTask(chat.id))).toBe(404);
    expect(await status(other.listEvents(chat.id))).toBe(404);
    expect(await status(other.streamEvents(chat.id)[Symbol.asyncIterator]().next())).toBe(404);
    expect(await status(other.sendMessage(chat.id, { text: "hello" }))).toBe(404);
    expect((await other.listTasks()).tasks).toEqual([]);

    stop = await startConversations(store, models, settings, warn);
    const signal = AbortSignal.timeout(10000);
    let cursor = 0;
    for await (const event of owner.streamEvents(chat.id, { signal })) {
      if (event.type === "agent.message") {
        // The source marker parser holds trailing whitespace until the next chunk.
        expect(event.payload.text).toBe("Answer");
        cursor = event.seq;
        break;
      }
    }
    const parts: string[] = [];
    for await (const event of owner.streamEvents(chat.id, { signal, after: cursor })) {
      expect(event.seq).toBeGreaterThan(cursor);
      if (event.type === "agent.message") parts.push(String(event.payload.text));
      if (event.type === "task.completed") break;
    }
    expect(parts.join("")).toBe(" 1");
    await stop();
    const message = { text: "Give an example", requestId: crypto.randomUUID() };
    await owner.sendMessage(chat.id, message);
    await owner.sendMessage(chat.id, message);
    expect(await status(owner.sendMessage(chat.id, { ...message, text: "different" }))).toBe(409);
    stop = await startConversations(store, models, settings, warn);
    await vi.waitFor(
      async () =>
        expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed", turns: 2 }),
      { timeout: 5000 },
    );
    expect(models.requests).toHaveLength(2);
    // Sub-agents, documents and memory are all a chat without a repository has.
    expect(models.requests[1]?.tools).toEqual([
      { name: "spawn_agent" },
      { name: "message_agent" },
      { name: "write_document" },
      { name: "edit_document" },
      { name: "read_document" },
      { name: "update_checklist" },
      { name: "update_memory" },
    ]);
    expect(JSON.stringify(models.requests[1]?.messages)).toContain("Answer 1");
    expect(await store.loadTranscript(chat.id)).toEqual([
      { role: "user", content: prompt },
      { role: "assistant", content: "Answer 1" },
      { role: "user", content: message.text },
      { role: "assistant", content: "Answer 2" },
    ]);
    expect(warn).not.toHaveBeenCalled();
    await owner.deleteTask(chat.id);
    const own = await other.createTask({ repo: "ledger", prompt: "My task" });
    expect((await feed.next()).value).toMatchObject({
      kind: "upsert",
      task: { id: own.id },
    });
    await other.cancel(own.id);
    await feed.return?.();
    await stop();
    stop = undefined;
  }, 15000);
  it.each(["fails", "is stopped", "fails on the first message"])(
    "still knows what was asked after a turn %s",
    async (how) => {
      const { store } = db;
      const ask = "WRITE_TESTS for the ledger";
      let broken = true;
      const worker = new ScriptedModel((_, r) =>
        broken && promptOf(r).includes(ask)
          ? Array.from({ length: 9 }, () => [{ stop: "MAX_TOKENS" as const }])
          : [[{ text: "This explains the ledger." }]],
      );
      const until = (id: string, status: string) =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe(status), {
          timeout: 5000,
        });
      const send = (id: string, text: string) =>
        owner.sendMessage(id, { text, requestId: crypto.randomUUID() });
      const warn = vi.fn();
      stop = await startConversations(store, worker, settings, warn);
      const first = how === "fails on the first message";
      const { id } = await owner.createConversation({
        prompt: first ? ask : "Explain the ledger",
        requestId: crypto.randomUUID(),
      });
      await until(id, first ? "failed" : "completed");
      if (how === "is stopped") {
        await stop();
        await send(id, ask);
        await owner.cancel(id);
        await until(id, "cancelled");
        stop = await startConversations(store, worker, settings, warn);
      } else if (!first) {
        await send(id, ask);
        await until(id, "failed");
      }
      if (how !== "is stopped") {
        expect((await owner.getTask(id)).error).toContain("cut off");
        expect(warn.mock.calls).toEqual([
          [{ taskId: id, reason: "output_limit", finishReason: "MAX_TOKENS" }],
        ]);
      }
      broken = false;
      await send(id, "can you try again");
      await until(id, "completed");
      const seen = worker.requests.at(-1)!.messages;
      expect(JSON.stringify(seen).split(ask)).toHaveLength(2);
      expect(seen.map((m) => m.role)).toEqual(
        first ? ["user", "assistant", "user"] : ["user", "assistant", "user", "assistant", "user"],
      );
      expect(JSON.stringify(seen)).toContain(how === "is stopped" ? "stopped" : "cut off");
      await owner.deleteTask(id);
      await stop();
      stop = undefined;
    },
  );
  it("keeps the request of a turn that was given up after repeated crashes", async () => {
    const { store, pool } = db;
    const { id } = await owner.createConversation({
      prompt: "Explain the ledger",
      requestId: crypto.randomUUID(),
    });
    const worker = "conversation:crashed";
    expect((await store.claimConversation(worker, 30_000, 5))?.id).toBe(id);
    await pool.query(
      "UPDATE tasks SET attempts=3, lease_expires_at=now()-interval '1 second' WHERE id=$1",
      [id],
    );
    await store.recoverConversations(3);
    expect((await owner.getTask(id)).status).toBe("failed");
    expect(await store.loadTranscript(id)).toMatchObject([
      { role: "user", content: "Explain the ledger" },
      { role: "assistant", unfinished: true },
    ]);
    await owner.deleteTask(id);
  });
  it("logs and reports a reply that ran out of time", async () => {
    const limit = new AbortController();
    const real = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => (ms === 600_000 ? limit.signal : real(ms)));
    const worker = new ScriptedModel(() => {
      limit.abort(new DOMException("private detail", "TimeoutError"));
      return [[{ text: "Too late" }]];
    });
    const warn = vi.fn();
    stop = await startConversations(db.store, worker, settings, warn);
    try {
      const { id } = await owner.createConversation({ prompt, requestId: crypto.randomUUID() });
      await vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("failed"));
      expect((await owner.getTask(id)).error).toContain("took too long");
      expect(warn.mock.calls).toEqual([[{ taskId: id, reason: "timeout" }]]);
      await owner.deleteTask(id);
    } finally {
      timeout.mockRestore();
      await stop();
      stop = undefined;
    }
  });
  it("stops an in-flight answer, resumes from saved context and keeps failures private", async () => {
    const { store } = db;
    const workerModels = new ScriptedModel((run) =>
      run === 3
        ? Array.from({ length: 9 }, () => [
            { tool: "unexpected", input: { secret: "sensitive detail" } },
            { stop: "MAX_TOKENS" as const },
          ])
        : [[{ text: "partial" }, { text: " answer" }]],
    );
    const warning = vi.fn();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = store.writeConversation.bind(store);
    // Holds the answer once its first words are written. The turn reports its context before.
    const batch = vi.spyOn(store, "writeConversation").mockImplementation(async (...args) => {
      const ok = await write(...args);
      if (args[2].kind === "delta") await held;
      return ok;
    });
    stop = await startConversations(store, workerModels, settings, warning);
    try {
      const chat = await owner.createConversation({ ...input, requestId: crypto.randomUUID() });
      await vi.waitFor(() =>
        expect(batch.mock.calls.map(([, , update]) => update.kind)).toContain("delta"),
      );
      expect((await owner.getTask(chat.id)).status).toBe("running");
      await owner.cancel(chat.id);
      release();
      await vi.waitFor(async () => expect((await owner.getTask(chat.id)).status).toBe("cancelled"));
      const stopped = [
        { role: "user", content: prompt },
        {
          role: "assistant",
          unfinished: true,
          content: expect.stringContaining("user stopped") as unknown,
        },
      ];
      expect(await store.loadTranscript(chat.id)).toEqual(stopped);
      await owner.sendMessage(chat.id, { text: "Please resume" });
      await vi.waitFor(async () => expect((await owner.getTask(chat.id)).status).toBe("completed"));
      const saved = await store.loadTranscript(chat.id);
      expect(saved).toEqual([
        { role: "user", content: prompt },
        { role: "assistant", content: expect.stringContaining("user stopped") as unknown },
        { role: "user", content: "Please resume" },
        { role: "assistant", content: "partial answer" },
      ]);
      await owner.sendMessage(chat.id, { text: "Another question" });
      await vi.waitFor(async () => expect((await owner.getTask(chat.id)).status).toBe("failed"));
      expect(await store.loadTranscript(chat.id)).toEqual([
        ...(saved as unknown[]),
        { role: "user", content: "Another question" },
        {
          role: "assistant",
          unfinished: true,
          content: expect.stringContaining("not completed") as unknown,
        },
      ]);
      expect(JSON.stringify(await owner.listEvents(chat.id))).not.toContain("sensitive detail");
      expect(warning.mock.calls).toEqual([
        [{ taskId: chat.id, reason: "output_limit", finishReason: "MAX_TOKENS" }],
      ]);
      await owner.deleteTask(chat.id);
    } finally {
      release();
      batch.mockRestore();
      await stop();
      stop = undefined;
    }
  });
});

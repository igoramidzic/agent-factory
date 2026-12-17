import { randomUUID } from "node:crypto";
import { createAccountClient, createClient } from "@af/client";
import { listTasksResponseSchema, taskDetailSchema } from "@af/core";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createLocalAuth, createTokenAuth, generateToken, hashToken } from "../src/auth";

describe.skipIf(!hasTestDatabase)("agent connections", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let baseUrl: string;
  const clients: Client[] = [];

  async function login(name: string) {
    const user = (await db.store.findUserByEmail(`${name}@example.com`))!;
    const token = generateToken();
    const { id } = await db.store.createApiToken({
      userId: user.id,
      name,
      tokenHash: hashToken(token),
    });
    const options = { baseUrl, token };
    return { id, token, user, account: createAccountClient(options), api: createClient(options) };
  }

  async function connect(token?: string) {
    const client = new Client({ name: "test", version: "1" });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(baseUrl + "/v1/mcp"), {
        requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} },
      }),
    );
    return client;
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await syncCatalog(
      db.pool,
      {
        version: 1,
        defaults: { scmProvider: "gitlab" },
        users: ["ada", "eve"].map((name) => ({
          email: name + "@example.com",
          name,
          admin: false,
          scm: {},
        })),
        tlas: [
          {
            key: "PAY",
            name: "Payments",
            description: "",
            submission: "members",
            members: ["ada@example.com", "eve@example.com"],
            repos: [
              {
                name: "ledger",
                slug: "test/ledger",
                description: "",
                aliases: ["books"],
                readOnly: false,
              },
            ],
          },
        ],
      },
      { scmProvider: "gitlab" },
    );
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      maxActiveTasks: 1,
      tasksVisibleToEveryone: true,
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    await app.close();
    await db.cleanup();
  });

  it("offers only intake tools, connects to the real queue and keeps shared tasks private", async () => {
    const ada = await login("ada");
    const eve = await login("eve");
    const { token } = await ada.account.createMcpToken("Antigravity");
    const agent = await connect(token);
    const other = await connect(eve.token);
    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_task",
      "list_repos",
      "list_tasks",
      "submit_task",
    ]);
    expect(tools.find((t) => t.name === "submit_task")?.description).not.toContain("reply_to_task");
    expect((await agent.callTool({ name: "list_repos" })).structuredContent).toMatchObject({
      tlas: [{ key: "PAY", repos: [{ name: "ledger" }] }],
    });
    const requestId = randomUUID();
    const prompt = "PAY-42 Fix rounding";
    const args = {
      request_id: requestId,
      prompt,
      repo: "books",
      base_branch: "develop",
      max_review_rounds: 2,
      requesterId: eve.user.id,
    };
    const start = () => agent.callTool({ name: "submit_task", arguments: args });
    const [first, retry] = await Promise.all([start(), start()]);
    const { task } = z.object({ task: taskDetailSchema }).parse(first.structuredContent);
    expect(task).toMatchObject({ status: "queued", repo: "ledger", mine: true });
    expect(retry.structuredContent).toMatchObject({ task: { id: task.id } });
    expect(await db.store.getTask(task.id)).toMatchObject({
      requesterId: ada.user.id,
      options: { baseBranch: "develop", maxReviewRounds: 2 },
    });
    expect((await ada.api.listTasks()).tasks.map((t) => t.id)).toEqual([task.id]);
    expect((await ada.api.listEvents(task.id)).events.map((e) => e.type)).toEqual([
      "task.created",
      "repo.resolved",
    ]);
    expect(
      (await agent.callTool({ name: "get_task", arguments: { task_id: task.id } }))
        .structuredContent,
    ).toMatchObject({ task: { id: task.id } });
    expect((await eve.api.getTask(task.id)).mine).toBe(false);
    expect(
      (await other.callTool({ name: "get_task", arguments: { task_id: task.id } })).isError,
    ).toBe(true);
    expect(
      (await other.callTool({ name: "list_tasks", arguments: { scope: "everyone" } }))
        .structuredContent,
    ).toMatchObject({ tasks: [] });
    expect(
      (await agent.callTool({ name: "delete_task", arguments: { task_id: task.id } })).isError,
    ).toBe(true);
    const apiBody = {
      requestId,
      prompt,
      repo: "PAY/ledger",
      baseBranch: "develop",
      maxReviewRounds: 2,
    };
    const replay = await app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${ada.token}` },
      payload: apiBody,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ id: task.id });
    await expect(ada.api.createTask({ ...apiBody, pr: 12 })).rejects.toMatchObject({ status: 409 });
    expect((await eve.api.createTask(apiBody)).id).not.toBe(task.id);
    await ada.api.cancel(task.id);
    expect((await start()).structuredContent).toMatchObject({
      task: { id: task.id, status: "cancelled" },
    });
  });

  it("checks catalog, quota and errors before exposing results", async () => {
    const ada = await login("ada");
    const agent = await connect(ada.token);
    const submit = (repo: string) =>
      agent.callTool({ name: "submit_task", arguments: { repo, prompt: "fix" } });
    const refused = await submit("OTHER/private");
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("catalog");
    const results = await Promise.all([submit("books"), submit("books")]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(JSON.stringify(results.find((r) => r.isError)?.content)).toContain("too_many_tasks");
    vi.spyOn(db.store, "listCatalogForUser").mockRejectedValueOnce(new Error("private db error"));
    const error = await agent.callTool({ name: "list_repos" });
    expect(error.isError).toBe(true);
    expect(JSON.stringify(error)).not.toContain("private db error");
  });

  it("pages all matching tasks, including tied timestamps, across HTTP and MCP", async () => {
    const ada = await login("ada");
    const agent = await connect(ada.token);
    const ids: string[] = [];
    for (const prompt of ["one", "two", "three"]) {
      const task = await ada.api.createTask({ repo: "books", prompt });
      ids.push(task.id);
      await ada.api.cancel(task.id);
    }
    await db.pool.query("UPDATE tasks SET created_at='2025-05-22 12:34:56.123456+00'");
    await ada.api.createTask({ repo: "books", prompt: "still active" });
    const page = await agent.callTool({
      name: "list_tasks",
      arguments: { limit: 1, status: "cancelled" },
    });
    const first = listTasksResponseSchema.parse(page.structuredContent);
    expect(first.tasks).toHaveLength(1);
    expect(JSON.stringify(page.content)).toContain(first.nextCursor);
    const second = await agent.callTool({
      name: "list_tasks",
      arguments: { limit: 1, status: "cancelled", cursor: first.nextCursor },
    });
    const next = listTasksResponseSchema.parse(second.structuredContent);
    const last = await ada.api.listTasks({
      cursor: next.nextCursor!,
      status: "cancelled",
      limit: 1,
    });
    expect(last.nextCursor).toBeNull();
    expect([...first.tasks, ...next.tasks, ...last.tasks].map((t) => t.id)).toEqual(
      ids.sort().reverse(),
    );
    await expect(ada.api.listTasks({ cursor: "bad" })).rejects.toMatchObject({ status: 400 });
    await expect(
      ada.api.listTasks({ cursor: first.nextCursor!, before: new Date().toISOString() }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("scopes tokens to MCP, never lists secrets, and enforces expiry and revocation on every call", async () => {
    const ada = await login("ada");
    const eve = await login("eve");
    await expect(ada.account.createMcpToken(" ")).rejects.toMatchObject({ status: 400 });
    const issued = await ada.account.createMcpToken("Laptop");
    expect(issued.token).toMatch(/^afm_/);
    expect(await db.store.findUserByTokenHash(hashToken(issued.token))).toBeNull();
    const scoped = { baseUrl, token: issued.token };
    await expect(createClient(scoped).listTasks()).rejects.toMatchObject({ status: 401 });
    await expect(createAccountClient(scoped).createMcpToken("nested")).rejects.toMatchObject({
      status: 401,
    });
    const agent = await connect(issued.token);
    const active = await ada.account.listMcpTokens();
    expect(active).toMatchObject([{ name: "Laptop" }]);
    expect(active[0]?.lastUsedAt).toBeTypeOf("string");
    expect(await eve.account.listMcpTokens()).toEqual([]);
    const listed = await app.inject({
      method: "GET",
      url: "/v1/me/mcp-tokens",
      headers: { authorization: `Bearer ${ada.token}` },
    });
    expect(listed.json()).toEqual(active);
    await expect(eve.account.revokeMcpToken(issued.id)).rejects.toMatchObject({ status: 404 });
    await expect(ada.account.revokeMcpToken(ada.id)).rejects.toMatchObject({ status: 404 });
    await ada.account.revokeMcpToken(issued.id);
    await expect(agent.listTools()).rejects.toThrow();
    const temporary = await ada.account.createMcpToken("temporary");
    await db.pool.query(
      "UPDATE api_tokens SET mcp_expires_at=now()-interval '1 hour' WHERE id=$1",
      [temporary.id],
    );
    expect(await ada.account.listMcpTokens()).toEqual([]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/mcp",
          headers: { authorization: `Bearer ${temporary.token}` },
          payload: {},
        })
      ).statusCode,
    ).toBe(401);
  });

  it("requires authentication, refuses browser origins and does not expose a session stream", async () => {
    const { token } = await login("ada");
    const url = "/v1/mcp";
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: {},
          headers: { ...headers, origin: "https://example.net" },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ method: "POST", url, payload: [], headers })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(405);
    await app.close();
    app = await buildApp({
      store: db.store,
      auth: createLocalAuth(db.store, { email: "ada@example.com", displayName: "Ada" }),
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    expect((await (await connect()).listTools()).tools).toHaveLength(4);
    expect(
      (await app.inject({ method: "POST", url, headers: { host: "other.test" }, payload: {} }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: "/v1/me/mcp-tokens", payload: { name: "Local" } }))
        .statusCode,
    ).toBe(404);
  });
});

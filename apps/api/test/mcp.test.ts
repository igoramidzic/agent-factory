import { randomUUID } from "node:crypto";
import { createAccountClient, createClient } from "@af/client";
import { listTasksResponseSchema, taskDetailSchema } from "@af/core";
import { syncCatalog } from "@af/db";
import { createGitLabDirectory } from "@af/scm-gitlab";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { createServer } from "@af/mcp-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createGitHubConnect } from "../src/github";
import { createGitLabConnect } from "../src/gitlab";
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
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    await app.close();
    await db.cleanup();
  });

  it("offers only intake tools, connects to the real queue and keeps tasks private", async () => {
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
      requesterId: eve.user.id,
    };
    const start = () => agent.callTool({ name: "submit_task", arguments: args });
    const [first, retry] = await Promise.all([start(), start()]);
    const { task } = z.object({ task: taskDetailSchema }).parse(first.structuredContent);
    expect(task).toMatchObject({
      status: "queued",
      repo: "ledger",
      startSource: "mcp",
    });
    expect(retry.structuredContent).toMatchObject({ task: { id: task.id } });
    expect(await db.store.getTask(task.id)).toMatchObject({
      requesterId: ada.user.id,
      options: { baseBranch: "develop", workflow: "conversation", startSource: "mcp" },
    });
    expect((await ada.api.listTasks()).tasks).toMatchObject([{ id: task.id, startSource: "mcp" }]);
    expect((await ada.api.listEvents(task.id)).events.map((e) => e.type)).toEqual(["task.created"]);
    expect(
      (await agent.callTool({ name: "get_task", arguments: { task_id: task.id } }))
        .structuredContent,
    ).toMatchObject({ task: { id: task.id } });
    await expect(eve.api.getTask(task.id)).rejects.toMatchObject({ status: 404 });
    expect(
      (await other.callTool({ name: "get_task", arguments: { task_id: task.id } })).isError,
    ).toBe(true);
    expect(
      (await other.callTool({ name: "list_tasks", arguments: {} })).structuredContent,
    ).toMatchObject({ tasks: [] });
    expect(
      (await agent.callTool({ name: "delete_task", arguments: { task_id: task.id } })).isError,
    ).toBe(true);
    const apiBody = {
      requestId,
      prompt,
      repo: "PAY/ledger",
      baseBranch: "develop",
    };
    const replay = await app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${ada.token}` },
      payload: apiBody,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ id: task.id, startSource: "mcp" });
    await expect(ada.api.createTask({ ...apiBody, baseBranch: "other" })).rejects.toMatchObject({
      status: 409,
    });
    const manual = await eve.api.createTask(apiBody);
    expect(manual.id).not.toBe(task.id);
    expect(manual.startSource).toBe("manual");
    expect(
      (await other.callTool({ name: "submit_task", arguments: args })).structuredContent,
    ).toMatchObject({ task: { id: manual.id, startSource: "manual" } });
    await ada.api.cancel(task.id);
    expect((await start()).structuredContent).toMatchObject({
      task: { id: task.id, status: "cancelled" },
    });
  });

  it("lists local GitHub choices without adding them and connects only the selected writable project", async () => {
    const project = {
      slug: "test/ledger",
      description: "GitHub project",
      defaultBranch: "main",
      archived: false,
      canPush: true,
    };
    const projects = [
      project,
      { ...project, slug: "me/read", canPush: false },
      { ...project, slug: "me/empty", defaultBranch: "" },
      { ...project, slug: "me/old", archived: true },
    ];
    const status = vi.fn(async () => ({ login: "me", projects }));
    const get = vi.fn(async (slug: string) => projects.find((p) => p.slug === slug)!);
    const github = createGitHubConnect(db.store, { status, get });
    await app.close();
    app = await buildApp({
      store: db.store,
      auth: createLocalAuth(db.store, { email: "ada@example.com", displayName: "Ada" }),
      github,
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const agent = await connect();
    const api = createClient({ baseUrl });
    const before = await api.catalog();
    const list = () => agent.callTool({ name: "list_repos" });
    const result = await list();
    expect(result.structuredContent).toMatchObject({
      tlas: [{ key: "PAY", repos: [{ slug: "test/ledger", scmProvider: "gitlab" }] }],
      github: [
        { repo: "github:test/ledger", slug: "test/ledger" },
        { slug: "me/read", blocked: "No push access" },
        { slug: "me/empty", blocked: "No default branch" },
        { slug: "me/old", blocked: "Archived" },
      ],
    });
    expect(JSON.stringify(result.content)).toContain("github:test/ledger");
    expect(JSON.stringify(result.content)).toContain("No push access");
    expect(get).not.toHaveBeenCalled();
    expect(await api.catalog()).toEqual(before);
    const submit = (repo: string, extra = {}) =>
      agent.callTool({ name: "submit_task", arguments: { repo, prompt: "fix", ...extra } });
    expect((await submit("github:../bad")).isError).toBe(true);
    expect((await submit("github:test/ledger", { tla: "PAY" })).isError).toBe(true);
    expect(get).not.toHaveBeenCalled();
    for (const slug of ["me/read", "me/empty", "me/old"]) {
      expect((await submit("github:" + slug)).isError).toBe(true);
    }
    expect(await api.catalog()).toEqual(before);
    expect((await api.listTasks()).tasks).toEqual([]);
    const request_id = randomUUID();
    const started = await submit("github:test/ledger", { request_id });
    expect(started.structuredContent).toMatchObject({
      task: { tla: "github", repo: "test/ledger", startSource: "mcp" },
    });
    expect((await submit("github:test/ledger", { request_id })).structuredContent).toEqual(
      started.structuredContent,
    );
    expect((await api.listTasks()).tasks).toHaveLength(1);
    const after = await list();
    const saved = (await api.catalog()).tlas;
    expect(after.structuredContent).toMatchObject({
      tlas: saved,
      github: [{ slug: "me/read" }, { slug: "me/empty" }, { slug: "me/old" }],
    });
    status.mockRejectedValueOnce(new Error("secret"));
    const partial = await list();
    expect(partial.structuredContent).toMatchObject({ tlas: saved });
    expect(JSON.stringify(partial.content)).toContain("GitHub discovery unavailable");
    expect(JSON.stringify(partial)).not.toContain("secret");
  });

  it("never exposes the machine's GitHub directory to a token client", async () => {
    const status = vi.fn();
    const get = vi.fn();
    await app.close();
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      github: createGitHubConnect(db.store, { status, get }),
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const agent = await connect((await login("ada")).token);
    expect((await agent.callTool({ name: "list_repos" })).structuredContent).not.toHaveProperty(
      "github",
    );
    expect(
      (
        await agent.callTool({
          name: "submit_task",
          arguments: { repo: "github:test/ledger", prompt: "fix" },
        })
      ).isError,
    ).toBe(true);
    expect(status).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  async function gitlabFactory(shared = false) {
    const ada = await login("ada");
    const eve = await login("eve");
    const project = (id: number, path: string, extra = {}) => ({
      id,
      path_with_namespace: path,
      default_branch: "develop",
      permissions: { project_access: { access_level: 30 } },
      ...extra,
    });
    const projects = [
      project(8, "group/sub/api", { permissions: {} }),
      project(11, "group/read", { permissions: {} }),
      project(15, "group/empty", { default_branch: null }),
      project(16, "group/old", { archived: true }),
      project(22, "group/other/api"),
      project(23, "test/ledger"),
    ];
    const requests: URL[] = [];
    const url = "https://gitlab.example.test";
    const directory = createGitLabDirectory({
      url,
      token: "glpat-secret",
      fetch: async (input) => {
        const request = new URL(input instanceof Request ? input.url : input);
        requests.push(request);
        const q = request.searchParams;
        const path = decodeURIComponent(request.pathname.slice("/api/v4/projects/".length));
        if (path === "group/error" || q.get("search") === "error") throw new Error("glpat-secret");
        if (path === "group/renamed") return Response.json(projects[0]);
        if (path) {
          const item = projects.find((p) => p.path_with_namespace === path);
          return Response.json(item ?? {}, { status: item ? 200 : 404 });
        }
        return Response.json(
          projects
            .filter(
              (p) =>
                p.id > Number(q.get("id_after")) &&
                (!q.has("id_before") || p.id < Number(q.get("id_before"))) &&
                p.path_with_namespace.includes(q.get("search") ?? "") &&
                (!q.has("min_access_level") || p.id !== 11),
            )
            .slice(0, Number(q.get("per_page"))),
        );
      },
    });
    await app.close();
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      gitlab: createGitLabConnect({
        url,
        catalogPath: null,
        store: db.store,
        directory: shared
          ? directory
          : async (userId) => (userId === ada.user.id ? directory : null),
      }),
    });
    baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const api = createClient({ baseUrl, token: ada.token });
    const before = await api.catalog();
    const account = createAccountClient({ baseUrl, token: ada.token });
    const agent = await connect((await account.createMcpToken("GitLab")).token);
    const list = (args = {}) => agent.callTool({ name: "list_repos", arguments: args });
    const start = (repo: string, extra = {}, caller = agent) =>
      caller.callTool({
        name: "submit_task",
        arguments: { prompt: "Fix rounding", repo, ...extra },
      });
    return { api, requests, before, list, start, eve };
  }

  it("discovers GitLab projects with stable pagination, search and inherited permissions", async () => {
    const { api, requests, before, list } = await gitlabFactory();
    const first = await list({ limit: 2 });
    expect(first.structuredContent).toMatchObject({
      tlas: before.tlas,
      gitlab: [{ repo: "gitlab:group/sub/api" }, { slug: "group/read", blocked: "No push access" }],
      nextCursor: "11",
    });
    expect(JSON.stringify(first.content)).toContain("gitlab:group/sub/api");
    expect(JSON.stringify(first.content)).toContain("11");
    expect(requests[0]?.searchParams.get("membership")).toBe("true");
    expect(requests[0]?.searchParams.get("order_by")).toBe("id");
    expect(requests[0]?.searchParams.get("sort")).toBe("asc");
    expect((await list({ cursor: "11" })).structuredContent).toMatchObject({
      tlas: [],
      gitlab: [
        { slug: "group/empty", blocked: "No default branch" },
        { slug: "group/old", blocked: "Archived" },
        { repo: "gitlab:group/other/api" },
      ],
      nextCursor: null,
    });
    expect((await list({ search: "sub", scope: "all" })).structuredContent).toMatchObject({
      tlas: [],
      gitlab: [{ repo: "gitlab:group/sub/api" }],
    });
    expect(requests.at(-1)?.searchParams.has("membership")).toBe(false);
    expect(requests.at(-1)?.searchParams.get("search_namespaces")).toBe("true");
    expect((await list({ cursor: "-1" })).isError).toBe(true);
    const failed = await list({ search: "error" });
    expect(JSON.stringify(failed.content)).toContain("GitLab discovery unavailable");
    expect(JSON.stringify(failed)).not.toContain("glpat-secret");
    expect(await api.catalog()).toEqual(before);
  });

  it("does not expose a shared factory credential as a caller's own GitLab access", async () => {
    const { list, start, requests, before } = await gitlabFactory(true);
    const result = await list({ scope: "all" });
    expect(result.structuredContent).toMatchObject(before);
    expect(JSON.stringify(result.content)).toContain("shared GitLab account");
    expect((await start("gitlab:group/sub/api")).isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("refuses ambiguous, inaccessible, renamed and unwritable projects before saving", async () => {
    const { api, requests, before, start, eve } = await gitlabFactory();
    const other = await connect(eve.token);
    const count = requests.length;
    expect(JSON.stringify(await other.callTool({ name: "list_repos" }))).not.toContain("group/sub");
    expect((await start("gitlab:group/sub/api", {}, other)).isError).toBe(true);
    expect((await start("gitlab:group/sub/api", { tla: "PAY" })).isError).toBe(true);
    expect((await start("gitlab:../other")).isError).toBe(true);
    expect(requests).toHaveLength(count);
    for (const slug of ["empty", "read", "old", "missing", "renamed", "error"]) {
      const result = await start("gitlab:group/" + slug);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("glpat-secret");
    }
    expect(await api.catalog()).toEqual(before);
    expect((await api.listTasks()).tasks).toHaveLength(0);
  });

  it("reuses catalog entries and preserves concurrent personal project selections and retries", async () => {
    const { api, start, before, eve } = await gitlabFactory();
    const existing = await start("gitlab:test/ledger");
    expect(existing.structuredContent).toMatchObject({ task: { tla: "PAY", repo: "ledger" } });
    expect(await api.catalog()).toEqual(before);
    const request_id = randomUUID();
    const add = () => start("gitlab:group/sub/api", { request_id });
    const [a, b] = await Promise.all([add(), start("gitlab:group/other/api")]);
    expect(a.isError).toBeUndefined();
    expect(b.isError).toBeUndefined();
    const id = z.object({ task: taskDetailSchema }).parse(a.structuredContent).task.id;
    expect((await add()).structuredContent).toMatchObject({ task: { id } });
    const saved = (await api.catalog()).tlas.find((t) => t.key === "gitlab")!;
    expect(saved.repos.map((r) => r.slug).sort()).toEqual(["group/other/api", "group/sub/api"]);
    expect((await api.listTasks()).tasks).toHaveLength(3);
    expect((await createClient({ baseUrl, token: eve.token }).catalog()).tlas).toEqual(before.tlas);
  });

  it("round-trips repository discovery and first-time selection over the stdio server's REST client", async () => {
    const { api } = await gitlabFactory();
    const server = createServer(api);
    const agent = new Client({ name: "stdio-test", version: "1" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([agent.connect(clientSide), server.connect(serverSide)]);
    try {
      const found = await agent.callTool({
        name: "list_repos",
        arguments: { search: "other", scope: "all", limit: 1 },
      });
      expect(found.structuredContent).toMatchObject({
        gitlab: [{ repo: "gitlab:group/other/api" }],
      });
      const result = await agent.callTool({
        name: "submit_task",
        arguments: { prompt: "Fix retry", repo: "gitlab:group/other/api" },
      });
      expect(result.structuredContent).toMatchObject({
        task: { tla: "gitlab", repo: "api", startSource: "mcp" },
      });
      expect((await api.listTasks()).tasks).toMatchObject([{ startSource: "mcp" }]);
      expect((await api.catalog({ discover: "gitlab", search: "other" })).gitlab).toEqual([]);
    } finally {
      await agent.close();
      await server.close();
    }
  });

  it("keeps an earlier task tied to its original project when a new selection reuses its name", async () => {
    const { api, start } = await gitlabFactory();
    const result = await start("gitlab:group/sub/api");
    const { task } = z.object({ task: taskDetailSchema }).parse(result.structuredContent);
    const repoId = (await db.store.getTask(task.id))!.repoId!;
    await api.setGitLabRepo("group/sub/api", false);
    expect((await start("gitlab:group/other/api")).isError).toBeUndefined();
    expect((await db.store.getRepo(repoId))?.slug).toBe("group/sub/api");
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

  it("limits how many tokens one person asks for at a time", async () => {
    const [ada, eve] = [await login("ada"), await login("eve")];
    const ask = async (person: typeof ada) => {
      const { id } = await person.account.createMcpToken("Laptop");
      await person.account.revokeMcpToken(id);
    };
    const limited = { status: 429, code: "rate_limited" };
    await expect(
      (async () => {
        for (let i = 0; i < 11; i++) await ask(ada);
      })(),
    ).rejects.toMatchObject(limited);
    await ask(eve);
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

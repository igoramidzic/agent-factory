import { randomUUID } from "node:crypto";
import { ApiError, createClient } from "@af/client";
import { syncCatalog } from "@af/db";
import { createGitLabDirectory } from "@af/scm-gitlab";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createGitLabConnect } from "../src/gitlab";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";

describe.skipIf(!hasTestDatabase)("starting chats over HTTP", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let baseUrl: string;

  async function login(name: string) {
    const user = (await db.store.findUserByEmail(`${name}@example.com`))!;
    const token = generateToken();
    await db.store.createApiToken({ userId: user.id, name, tokenHash: hashToken(token) });
    return { token, user, api: createClient({ baseUrl, token }) };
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
    await app.close();
    await db.cleanup();
  });

  it("starts one chat per request ID and keeps it private", async () => {
    const ada = await login("ada");
    const eve = await login("eve");
    const input = {
      requestId: randomUUID(),
      prompt: "PAY-42 Fix rounding",
      repo: "books",
      baseBranch: "develop",
    };
    const [task, retry] = await Promise.all([ada.api.createTask(input), ada.api.createTask(input)]);
    expect(task).toMatchObject({ status: "queued", repo: "ledger", startSource: "manual" });
    expect(retry.id).toBe(task.id);
    expect(await db.store.getTask(task.id)).toMatchObject({
      requesterId: ada.user.id,
      options: { baseBranch: "develop", workflow: "conversation", startSource: "manual" },
    });
    expect((await ada.api.listEvents(task.id)).events.map((e) => e.type)).toEqual(["task.created"]);
    await expect(eve.api.getTask(task.id)).rejects.toMatchObject({ status: 404 });
    expect((await eve.api.listTasks()).tasks).toEqual([]);
    // The same repository by its full name is the same request.
    expect((await ada.api.createTask({ ...input, repo: "PAY/ledger" })).id).toBe(task.id);
    await expect(ada.api.createTask({ ...input, baseBranch: "other" })).rejects.toMatchObject({
      status: 409,
    });
    expect((await eve.api.createTask(input)).id).not.toBe(task.id);
    await ada.api.cancel(task.id);
    expect(await ada.api.createTask(input)).toMatchObject({ id: task.id, status: "cancelled" });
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
    const list = (query: Parameters<typeof api.catalog>[0] = {}) =>
      api.catalog({ discover: "gitlab", ...query });
    const start = (repo: string, extra = {}, caller = api) =>
      caller.createTask({ prompt: "Fix rounding", repo, ...extra });
    return { api, requests, before, list, start, eve };
  }

  it("discovers GitLab projects with stable pagination, search and inherited permissions", async () => {
    const { api, requests, before, list } = await gitlabFactory();
    const first = await list({ limit: 2 });
    expect(first).toMatchObject({
      tlas: before.tlas,
      gitlab: [{ repo: "gitlab:group/sub/api" }, { slug: "group/read", blocked: "No push access" }],
      nextCursor: "11",
    });
    expect(requests[0]?.searchParams.get("membership")).toBe("true");
    expect(requests[0]?.searchParams.get("order_by")).toBe("id");
    expect(requests[0]?.searchParams.get("sort")).toBe("asc");
    expect(await list({ cursor: "11" })).toMatchObject({
      tlas: [],
      gitlab: [
        { slug: "group/empty", blocked: "No default branch" },
        { slug: "group/old", blocked: "Archived" },
        { repo: "gitlab:group/other/api" },
      ],
      nextCursor: null,
    });
    expect(await list({ search: "sub", scope: "all" })).toMatchObject({
      tlas: [],
      gitlab: [{ repo: "gitlab:group/sub/api" }],
    });
    expect(requests.at(-1)?.searchParams.has("membership")).toBe(false);
    expect(requests.at(-1)?.searchParams.get("search_namespaces")).toBe("true");
    await expect(list({ cursor: "-1" })).rejects.toMatchObject({ status: 400 });
    const failed = await list({ search: "error" });
    expect(failed.warning).toContain("GitLab discovery unavailable");
    expect(JSON.stringify(failed)).not.toContain("glpat-secret");
    expect(await api.catalog()).toEqual(before);
  });

  it("does not expose a shared factory credential as a caller's own GitLab access", async () => {
    const { list, start, requests, before } = await gitlabFactory(true);
    const result = await list({ scope: "all" });
    expect(result).toMatchObject(before);
    expect(result.warning).toContain("shared GitLab account");
    await expect(start("gitlab:group/sub/api")).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it("refuses ambiguous, inaccessible, renamed and unwritable projects before saving", async () => {
    const { api, requests, before, start, eve } = await gitlabFactory();
    const other = createClient({ baseUrl, token: eve.token });
    const count = requests.length;
    expect(JSON.stringify(await other.catalog({ discover: "gitlab" }))).not.toContain("group/sub");
    await expect(start("gitlab:group/sub/api", {}, other)).rejects.toThrow();
    await expect(start("gitlab:group/sub/api", { tla: "PAY" })).rejects.toThrow();
    await expect(start("gitlab:../other")).rejects.toThrow();
    expect(requests).toHaveLength(count);
    for (const slug of ["empty", "read", "old", "missing", "renamed", "error"]) {
      const error: unknown = await start("gitlab:group/" + slug).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).message).not.toContain("glpat-secret");
    }
    expect(await api.catalog()).toEqual(before);
    expect((await api.listTasks()).tasks).toHaveLength(0);
  });

  it("reuses catalog entries and preserves concurrent personal project selections and retries", async () => {
    const { api, start, before, eve } = await gitlabFactory();
    expect(await start("gitlab:test/ledger")).toMatchObject({ tla: "PAY", repo: "ledger" });
    expect(await api.catalog()).toEqual(before);
    const requestId = randomUUID();
    const add = () => start("gitlab:group/sub/api", { requestId });
    const [{ id }] = await Promise.all([add(), start("gitlab:group/other/api")]);
    expect((await add()).id).toBe(id);
    const saved = (await api.catalog()).tlas.find((t) => t.key === "gitlab")!;
    expect(saved.repos.map((r) => r.slug).sort()).toEqual(["group/other/api", "group/sub/api"]);
    expect((await api.listTasks()).tasks).toHaveLength(3);
    expect((await createClient({ baseUrl, token: eve.token }).catalog()).tlas).toEqual(before.tlas);
  });

  it("keeps an earlier task tied to its original project when a new selection reuses its name", async () => {
    const { api, start } = await gitlabFactory();
    const task = await start("gitlab:group/sub/api");
    const repoId = (await db.store.getTask(task.id))!.repoId!;
    await api.setGitLabRepo("group/sub/api", false);
    await start("gitlab:group/other/api");
    expect((await db.store.getRepo(repoId))?.slug).toBe("group/sub/api");
  });

  it("checks catalog, quota and errors before exposing results", async () => {
    const ada = await login("ada");
    const submit = (repo: string) => ada.api.createTask({ repo, prompt: "fix" });
    await expect(submit("OTHER/private")).rejects.toThrow("catalog");
    const results = await Promise.allSettled([submit("books"), submit("books")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
      status: 429,
      code: "too_many_tasks",
    });
    vi.spyOn(db.store, "listCatalogForUser").mockRejectedValueOnce(new Error("private db error"));
    const error: unknown = await ada.api.catalog().catch((error: unknown) => error);
    expect(error).toMatchObject({ status: 500 });
    expect((error as ApiError).message).not.toContain("private db error");
  });

  it("pages all matching tasks, including tied timestamps", async () => {
    const ada = await login("ada");
    const ids: string[] = [];
    for (const prompt of ["one", "two", "three"]) {
      const task = await ada.api.createTask({ repo: "books", prompt });
      ids.push(task.id);
      await ada.api.cancel(task.id);
    }
    await db.pool.query("UPDATE tasks SET created_at='2025-05-22 12:34:56.123456+00'");
    await ada.api.createTask({ repo: "books", prompt: "still active" });
    const page = (cursor?: string | null) =>
      ada.api.listTasks({ limit: 1, status: "cancelled", ...(cursor && { cursor }) });
    const first = await page();
    expect(first.tasks).toHaveLength(1);
    const next = await page(first.nextCursor);
    const last = await page(next.nextCursor);
    expect(last.nextCursor).toBeNull();
    expect([...first.tasks, ...next.tasks, ...last.tasks].map((t) => t.id)).toEqual(
      ids.sort().reverse(),
    );
    await expect(ada.api.listTasks({ cursor: "bad" })).rejects.toMatchObject({ status: 400 });
    await expect(
      ada.api.listTasks({ cursor: first.nextCursor!, before: new Date().toISOString() }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

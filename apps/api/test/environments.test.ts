import { randomUUID } from "node:crypto";
import { createClient, listAllEvents } from "@af/client/browser";
import { content, fill, indexDatabase } from "@af/codebase-index/testing";
import { loadEnv, type ExecutionUpdate } from "@af/core";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { conversationCodebaseIndex } from "../src/codebase-index";
import { startConversations } from "../src/conversations";
import { conversationDiscovery } from "../src/discovery";
import { conversationRepositories } from "../src/repositories";

const service = { tla: "DEV", repo: "service" };
const web = { tla: "DEV", repo: "web" };
const template = { name: "Website", profile: "node" as const, repositories: [service, web] };
const close: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of close.splice(0).reverse()) await fn();
});

/** `extra`: a third repository that no project holds. */
async function setup(extra?: string) {
  const db = await createTestDatabase();
  close.push(() => db.cleanup());
  const { store, pool } = db;
  const backend = await createGitFixture({ "server.ts": "export const port = 3000;" });
  close.push(() => backend.cleanup());
  const frontend = await createGitFixture({ "app.ts": "export const port = 8000;\n" });
  close.push(() => frontend.cleanup());
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "git" },
      users: ["owner", "admin"].map((name) => ({
        name,
        email: name + "@example.com",
        admin: name === "admin",
        scm: {},
      })),
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          description: "",
          submission: "members",
          members: ["owner@example.com"],
          repos: [
            { name: service.repo, slug: backend.path },
            { name: web.repo, slug: frontend.path },
            ...(extra ? [{ name: "shared", slug: extra }] : []),
          ].map((repo, i) => ({
            ...repo,
            aliases: [],
            description: "",
            readOnly: !i,
          })),
        },
      ],
    },
    { scmProvider: "git" },
  );
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_GITLAB_ENABLED: "false",
    AF_GITHUB_ENABLED: "false",
  });
  const repositories = conversationRepositories(store, env);
  const discovery = conversationDiscovery(store, env, repositories);
  const titleModel = vi.fn(async () => {
    throw new Error("Title model unavailable");
  });
  const app = await buildApp({
    store,
    titleModel,
    auth: createTokenAuth(store),
    taskModels: { available: ["standard", "deep"], default: "standard" },
    chat: {
      shell: true,
      unisolated: false,
      web: false,
      autoPublish: true,
      publishes: ["git"],
    },
    discovery,
    privateRepositories: repositories,
    gitlabEnabled: false,
    storeDraft: store.taskDraft.bind(store),
    submitPublication: store.submitPublication.bind(store),
  });
  close.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const tokenFor = async (name: string) => {
    const token = generateToken();
    const user = (await store.findUserByEmail(name + "@example.com"))!;
    await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
    return token;
  };
  const token = await tokenFor("owner");
  /** Routes from before projects, which the client no longer calls. */
  const old =
    (route: string) =>
    async (method: string, body?: object, rest: string = "") => {
      const response = await fetch(`${baseUrl}/v1/${route}${rest}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      return [response.status, await response.json()] as const;
    };
  return {
    store,
    titleModel,
    pool,
    backend,
    frontend,
    owner: createClient({ token, baseUrl }),
    admin: createClient({ token: await tokenFor("admin"), baseUrl }),
    raw: { environments: old("environments"), "chat-projects": old("chat-projects") },
    env,
    repositories,
    discovery,
  };
}

describe.skipIf(!hasTestDatabase)("Chats launched on a project's repositories", () => {
  it("keeps a chat's launch settings but not a copy of the notes when the template changes", async () => {
    const { owner } = await setup();
    const instructions = "Use the offline test fixture.";
    await expect(
      owner.saveProject({ ...template, instructions: "a".repeat(16001) }),
    ).rejects.toMatchObject({ status: 400 });
    const env = await owner.saveProject({ ...template, instructions });
    expect((await owner.projects())[0]?.instructions).toBe(instructions);
    const chat = await owner.createConversation({
      ...service,
      contextRepos: [web],
      requestId: randomUUID(),
      prompt: "List the steps",
      environment: { id: env.id, version: env.version },
    });
    const updated = await owner.saveProject({ ...template, id: env.id, version: env.version });
    expect(updated.instructions).toBeUndefined();
    expect((await owner.getTask(chat.id)).environment).toEqual({
      ...template,
      id: env.id,
      version: env.version,
    });
  });

  it("binds authorized catalog identities and versions without exposing private settings", async () => {
    const { owner, admin, pool, frontend } = await setup();
    expect(await owner.catalog()).toMatchObject({ workspaceEnvironments: true });
    await expect(
      owner.saveProject({ ...template, repositories: [web, web] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      owner.saveProject({ ...template, repositories: [{ ...web, repo: "unknown" }] }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(owner.saveProject({ ...template, version: 1 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      // @ts-expect-error The client offers no such setting, but anybody can send one.
      owner.saveProject({ ...template, image: "untrusted" }),
    ).rejects.toMatchObject({ status: 400 });
    const saved = await owner.saveProject({ ...template, name: "  Website  " });
    expect(saved).toEqual({ ...template, id: saved.id, version: 1 });
    expect(await owner.projects()).toEqual([saved]);
    await expect(owner.saveProject({ ...template, name: "website" })).rejects.toMatchObject({
      status: 409,
    });
    expect(await admin.projects()).toEqual([]);
    await expect(admin.saveProject(saved)).rejects.toMatchObject({ status: 404 });
    await expect(admin.deleteProject(saved.id, saved.version)).rejects.toMatchObject({
      status: 404,
    });
    const environment = { id: saved.id, version: saved.version };
    const start = {
      requestId: randomUUID(),
      prompt: "Compare",
      environment,
      ...web,
      contextRepos: [service],
    };
    await expect(admin.createConversation(start)).rejects.toMatchObject({ status: 404 });
    await expect(owner.createTask(start)).rejects.toMatchObject({ status: 400 });
    await expect(owner.createConversation({ ...start, repo: undefined })).rejects.toMatchObject({
      status: 400,
    });
    await expect(owner.createConversation({ ...start, contextRepos: [] })).rejects.toMatchObject({
      status: 409,
    });
    const updates = await Promise.allSettled([
      owner.saveProject({ ...saved, profile: "dotnet" }),
      owner.saveProject({ ...saved, profile: "python" }),
    ]);
    expect(updates.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(updates.find((r) => r.status === "rejected")?.reason).toMatchObject({ status: 409 });
    const [changed] = await owner.projects();
    expect(changed).toMatchObject({ id: saved.id, version: 2 });
    await expect(owner.createConversation(start)).rejects.toMatchObject({ status: 409 });
    await expect(owner.deleteProject(saved.id, 1)).rejects.toMatchObject({ status: 409 });
    await pool.query("UPDATE repos SET slug=$1 WHERE name='service'", [frontend.path]);
    await expect(
      owner.createConversation({ ...start, environment: { ...environment, version: 2 } }),
    ).rejects.toMatchObject({ status: 409 });
    await pool.query("UPDATE repos SET active=false WHERE name='web'");
    await expect(owner.saveProject(changed!)).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.createConversation({ ...start, environment: { ...environment, version: 2 } }),
    ).rejects.toMatchObject({ status: 403 });
    await owner.deleteProject(saved.id, 2);
    expect(await owner.projects()).toEqual([]);
  });

  it("reads a third repository without changing the saved environment or its two pins", async () => {
    const shared = await createGitFixture({ "app.ts": "export const port = 9000;\n" });
    close.push(() => shared.cleanup());
    const { owner, admin, store, pool, env, repositories, discovery } = await setup(shared.path);
    const saved = await owner.saveProject(template);
    const chat = await owner.createConversation({
      requestId: randomUUID(),
      prompt: "Compare the ports with shared",
      turn: { intent: "ask" },
      environment: { id: saved.id, version: saved.version },
      ...web,
      contextRepos: [service],
    });
    const models = new ScriptedModel(() => [
      [{ tool: "search_repositories", input: { query: "", offset: 0 } }],
      [
        { tool: "read_file", input: { path: "app.ts" } },
        { tool: "read_file", input: { repository: "DEV/service", path: "server.ts" } },
        { tool: "read_file", input: { repository: "DEV/shared", path: "app.ts" } },
      ],
      [
        {
          text: "They differ.\nAF_SOURCES: app.ts:1 DEV/service//server.ts:1 DEV/shared//app.ts:1",
        },
      ],
    ]);
    close.push(await startConversations(store, models, env, vi.fn(), { repositories, discovery }));
    await vi.waitFor(async () => expect((await owner.getTask(chat.id)).status).toBe("completed"), {
      timeout: 5000,
    });
    const names = models.requests[0]!.tools.map((t) => t.name);
    expect(names).toContain("search_repositories");
    expect(names).not.toContain("propose_repository");
    const page = JSON.stringify(models.requests[1]!.messages.at(-1));
    expect(page).toContain("DEV/shared");
    expect(page).not.toContain("DEV/service");
    expect(page).not.toContain("DEV/web");
    const result = (await listAllEvents(owner, chat.id)).findLast(
      (e) => e.type === "task.completed",
    )!;
    expect(result.payload.citations).toMatchObject([
      { sha: chat.chat!.repositories![0]!.sha },
      { sha: chat.chat!.repositories![1]!.sha, repository: "DEV/service" },
      { sha: shared.head, repository: "DEV/shared", discovery: { provider: "git" } },
    ]);
    expect(await owner.taskSource(chat.id, result.seq, 2)).toEqual({
      lines: ["export const port = 9000;"],
    });
    await expect(admin.taskSource(chat.id, result.seq, 2)).rejects.toMatchObject({ status: 404 });
    expect((await owner.getTask(chat.id)).chat?.repositories).toEqual(chat.chat?.repositories);
    expect(await owner.projects()).toEqual([saved]);
    await pool.query("UPDATE repos SET active=false WHERE name='shared'");
    await expect(owner.taskSource(chat.id, result.seq, 2)).rejects.toMatchObject({ status: 404 });
  });

  it("finds a repository in the codebase index and reads it, for those who may", async () => {
    const shared = await createGitFixture({ "app.ts": "export const port = 9000;\n" });
    close.push(() => shared.cleanup());
    const { owner, store, env, repositories, discovery } = await setup(shared.path);
    const known = await indexDatabase();
    const port = content({ "app.ts": { names: ["port"], text: "gateway" } });
    await fill(known.store, { "dev/shared": port, "dev/hidden": port });
    const index = conversationCodebaseIndex({ ...env, DATABASE_URL: known.databaseUrl }, vi.fn())!;
    close.push(index.close);
    const { id } = await owner.createConversation({
      requestId: randomUUID(),
      prompt: "Which port has the gateway?",
      turn: { intent: "ask" },
    });
    const models = new ScriptedModel(() => [
      [{ tool: "search_codebase_index", input: { query: "gateway port" } }],
      [{ tool: "read_file", input: { repository: "DEV/shared", path: "app.ts" } }],
      [{ text: "It is 9000.\nAF_SOURCES: DEV/shared//app.ts:1" }],
    ]);
    const services = {
      repositories,
      codebaseIndex: index.open,
      discovery: ((user, signal) => ({
        ...discovery(user, signal),
        // The index knows it by its host, and the catalog of this test by its folder.
        readable: async (listed) =>
          listed.map(({ slug }) =>
            slug === "dev/shared"
              ? { provider: "git", slug: shared.path, ref: { tla: "DEV", repo: "shared" } }
              : undefined,
          ),
      })) satisfies typeof discovery,
    };
    close.push(await startConversations(store, models, env, vi.fn(), services));
    await vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
      timeout: 5000,
    });
    const [first, second] = models.requests;
    expect(first!.tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["search_codebase_index", "find_dependents", "find_references"]),
    );
    const found = JSON.stringify(second!.messages.at(-1));
    expect(found).toContain("DEV/shared");
    expect(found).not.toContain("hidden");
    const events = await listAllEvents(owner, id);
    expect(events.findLast((e) => e.type === "task.completed")!.payload.citations).toMatchObject([
      { sha: shared.head, repository: "DEV/shared", discovery: { provider: "git" } },
    ]);
  });

  it("opens the code behind a diagram, also after an edit that read nothing", async () => {
    const shared = await createGitFixture({ "app.ts": "export const port = 9000;\n" });
    close.push(() => shared.cleanup());
    const { owner, admin, store, env, repositories, discovery } = await setup(shared.path);
    const saved = await owner.saveProject(template);
    const chat = await owner.createConversation({
      requestId: randomUUID(),
      prompt: "Show how the ports fit together",
      turn: { intent: "ask" },
      environment: { id: saved.id, version: saved.version },
      ...web,
      contextRepos: [service],
    });
    const files = ["app.ts:1", "DEV/service//server.ts:1", "DEV/shared//app.ts", "gone.ts"];
    const name = "ports.diagram";
    const models = new ScriptedModel((turn) =>
      turn === 1
        ? [
            [{ tool: "search_repositories", input: { query: "", offset: 0 } }],
            [
              { tool: "read_file", input: { path: "app.ts" } },
              { tool: "read_file", input: { repository: "DEV/service", path: "server.ts" } },
              { tool: "read_file", input: { repository: "DEV/shared", path: "app.ts" } },
            ],
            [
              {
                tool: "write_document",
                input: {
                  name,
                  title: "Ports",
                  content: JSON.stringify({
                    parts: [{ id: "web", label: "Web", kind: "client", files }],
                  }),
                },
              },
            ],
            [{ text: "Here it is.\nAF_SOURCES: app.ts:1" }],
          ]
        : [
            [
              {
                tool: "edit_document",
                input: { name, edits: [{ old_text: '"Web"', new_text: '"Web app"' }] },
              },
            ],
            [{ text: "Renamed." }],
          ],
    );
    close.push(await startConversations(store, models, env, vi.fn(), { repositories, discovery }));
    const settled = (turns: number) =>
      vi.waitFor(
        async () =>
          expect(await owner.getTask(chat.id)).toMatchObject({ status: "completed", turns }),
        { timeout: 5000 },
      );
    await settled(1);
    const saves = async () =>
      (await listAllEvents(owner, chat.id)).filter(
        ({ type, payload }) => type === "agent.tool" && payload.document && payload.sources,
      );
    const [first] = await saves();
    expect(first!.payload.sources).toMatchObject([
      { file: files[0], citation: { path: "app.ts", startLine: 1, endLine: 1 } },
      { file: files[1], citation: { path: "server.ts", repository: "DEV/service" } },
      { file: files[2], citation: { path: "app.ts", sha: shared.head } },
    ]);
    const read = (index: number, by = owner, seq = first!.seq) =>
      by.taskSource(chat.id, seq, index);
    const answer = (await listAllEvents(owner, chat.id)).at(-1)!;
    expect(await read(0)).toEqual(await read(0, owner, answer.seq));
    expect((await read(1)).lines).not.toEqual((await read(0)).lines);
    expect(await read(2)).toEqual({ lines: ["export const port = 9000;"] });
    // Nobody else's, nothing that was not read, and no other call.
    await expect(read(0, admin)).rejects.toMatchObject({ status: 404 });
    await expect(read(3)).rejects.toMatchObject({ status: 404 });
    await expect(read(0, owner, first!.seq - 1)).rejects.toMatchObject({ status: 404 });

    // What the last answer cited still stands, so the next version opens it too.
    await owner.sendMessage(chat.id, { text: "Rename it" });
    await settled(2);
    const [, second] = await saves();
    expect(second!.payload).toMatchObject({
      document: { version: 2 },
      sources: [{ file: files[0], citation: { path: "app.ts" } }],
    });
    expect(await read(0, owner, second!.seq)).toEqual(await read(0));
  });

  it("pins both repos, uses the chosen target and supplies the original snapshot through publication", async () => {
    const { owner, admin, store, backend, frontend, env, repositories, titleModel } = await setup();
    const saved = await owner.saveProject(template);
    const environment = { id: saved.id, version: saved.version };
    const request = {
      requestId: randomUUID(),
      prompt: "Correct the port",
      turn: { intent: "edit" as const },
      baseBranch: "main",
      environment,
      ...web,
      contextRepos: [service],
    };
    const chat = await owner.createConversation(request);
    expect(titleModel).toHaveBeenCalledTimes(1);
    expect(chat).toMatchObject({
      title: request.prompt,
      environment: saved,
      repo: web.repo,
      chat: {
        edit: true,
        repositories: [
          { ...web, sha: frontend.head },
          { ...service, sha: backend.head },
        ],
      },
    });
    expect(await store.getTask(chat.id)).toMatchObject({
      state: { baseSha: frontend.head, pinnedConversation: true },
      options: { contextRepos: [{ revision: { sha: backend.head } }] },
    });
    await expect(admin.getTask(chat.id)).rejects.toMatchObject({ status: 404 });
    const next = await owner.saveProject({
      ...saved,
      profile: "python",
      repositories: [service],
    });
    await expect(
      owner.createConversation({ ...request, environment: { id: next.id, version: next.version } }),
    ).rejects.toMatchObject({ status: 409 });
    await owner.deleteProject(next.id, next.version);
    expect(await owner.createConversation(request)).toMatchObject({
      id: chat.id,
      environment: saved,
    });
    await expect(
      owner.createConversation({ ...request, requestId: randomUUID() }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await owner.listTasks()).tasks).toMatchObject([{ id: chat.id, environment: saved }]);

    const models = new ScriptedModel((_, request) =>
      request.system.startsWith("Classify user intent")
        ? [[{ text: "EDIT" }], [{ text: "Updated port." }]]
        : [
            [
              {
                tool: "edit_files",
                input: {
                  edits: [
                    { action: "replace", path: "app.ts", old_text: "8000", new_text: "3000" },
                  ],
                },
              },
            ],
          ],
    );
    const stop = await startConversations(store, models, env, vi.fn(), { repositories });
    close.push(stop);
    const limits = { max: 1, perUser: 1 };
    const claim = await vi.waitFor(
      async () => {
        const work = await store.claimWork("service", 30000, limits);
        if (!work?.execution) throw Error("Waiting for edit");
        return work.execution;
      },
      { timeout: 5000 },
    );
    expect(claim).toMatchObject({
      environment: saved,
      repo: { name: web.repo },
      revision: { sha: frontend.head },
    });
    const update = async (change: ExecutionUpdate) =>
      expect(await store.executionUpdate(chat.id, "service", claim.lease, change)).toBe("ok");
    await update({ phase: "checkout" });
    await update({ phase: "setup" });
    await update({ phase: "running", actualSha: frontend.head });
    await update({
      phase: "finish",
      captured: claim.proposal!.digest,
      result: {
        durationMs: 1,
        exitCode: 0,
        truncated: false,
        warm: false,
        actualSha: frontend.head,
        timing: {},
        stdout: "",
        stderr: "",
      },
    });
    await vi.waitFor(async () => expect((await owner.getTask(chat.id)).status).toBe("completed"), {
      timeout: 5000,
    });
    const draft = (await owner.taskChanges(chat.id)).draft!.current!;
    await owner.publication(chat.id, {
      action: "prepare",
      requestId: randomUUID(),
      revision: draft.id,
      branch: "work/port",
      message: "Correct the port",
    });
    const publication = (await store.claimWork("new", 30000, limits))!.publication!;
    expect(publication).toMatchObject({
      environment: saved,
      repo: { name: web.repo },
      action: { phase: "preparing", base: { sha: frontend.head }, target: "main", pushed: false },
    });
  }, 20000);
});

describe.skipIf(!hasTestDatabase)("Projects", () => {
  const bare = { profile: "auto", repositories: [], version: 1 };

  it("needs only a name, and keeps a project private to the person who made it", async () => {
    const { owner, admin } = await setup();
    expect(await owner.catalog()).toMatchObject({ projects: true });
    const notes = await owner.saveProject({ name: "  Notes " });
    expect(notes).toEqual({ ...bare, id: notes.id, name: "Notes" });
    const instructions = "a".repeat(16000);
    const site = await owner.saveProject({
      ...template,
      instructions,
    });
    expect(site).toEqual({ ...template, instructions, id: site.id, version: 1 });
    expect(await owner.projects()).toEqual([notes, site]);

    for (const [invalid, status] of [
      [{ name: " " }, 400],
      [{ name: "New", instructions: instructions + "a" }, 400],
      [{ name: "New", version: 1 }, 400],
      [{ name: "New", repositories: [web, web] }, 400],
      [{ name: "New", repositories: [{ ...web, repo: "unknown" }] }, 403],
      [{ name: "New", image: "untrusted" }, 400],
      [{ name: "notes" }, 409],
      [{ ...notes, version: 2 }, 409],
    ] as const)
      await expect(
        owner.saveProject(invalid as unknown as Parameters<typeof owner.saveProject>[0]),
      ).rejects.toMatchObject({ status });

    expect(await admin.projects()).toEqual([]);
    await expect(admin.saveProject(notes)).rejects.toMatchObject({ status: 404 });
    await expect(admin.deleteProject(notes.id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(
      admin.createConversation({ requestId: randomUUID(), prompt: "Hi", projectId: notes.id }),
    ).rejects.toMatchObject({ status: 404 });

    // A save replaces the whole project.
    const cleared = await owner.saveProject({ id: site.id, version: 1, name: "Site" });
    expect(cleared).toEqual({ ...bare, id: site.id, name: "Site", version: 2 });
    await expect(owner.deleteProject(site.id, 1)).rejects.toMatchObject({ status: 409 });
    await owner.deleteProject(site.id, 2);
    expect(await owner.projects()).toEqual([notes]);
  });

  it("shows older clients what they can read and keeps what they do not know", async () => {
    const { owner, admin, raw } = await setup();
    const notes = await owner.saveProject({ name: "Notes" });
    const site = await owner.saveProject({ ...template, instructions: "Use pnpm." });
    const known = { ...template, instructions: "Use pnpm.", id: site.id, version: 1 };
    const { environments, "chat-projects": names } = raw;
    expect(await environments("GET")).toEqual([200, [known]]);
    // The policy those clients send is accepted, and never stored or shown.
    const shop = { ...known, name: "Shop", version: 2 };
    expect(
      await environments("POST", { ...known, name: "Shop", dependencyAccess: "offline" }),
    ).toEqual([200, shop]);
    expect((await owner.projects())[1]).toEqual({ ...site, name: "Shop", version: 2 });
    for (const invalid of [
      { ...shop, dependencyAccess: "internet" },
      { ...shop, domains: ["example.org"] },
      { ...shop, repositories: [] },
    ])
      expect(await environments("POST", invalid)).toEqual([400, expect.anything()]);
    const chat = await owner.createConversation({
      ...service,
      contextRepos: [web],
      requestId: randomUUID(),
      prompt: "Compare",
      environment: { id: shop.id, version: shop.version },
    });
    expect(chat).toMatchObject({ projectId: site.id, environment: { name: "Shop", version: 2 } });
    expect(await admin.projects()).toEqual([]);

    expect(await names("GET")).toEqual([
      200,
      {
        projects: [
          { id: notes.id, name: "Notes" },
          { id: site.id, name: "Shop" },
        ],
      },
    ]);
    const renamed = { id: site.id, name: "Storefront" };
    expect(await names("POST", renamed)).toEqual([200, renamed]);
    expect((await owner.projects())[1]).toEqual({ ...site, name: "Storefront", version: 3 });
    expect(await names("POST", { name: "Plans" })).toEqual([200, expect.anything()]);
    expect(await names("DELETE", undefined, `/${notes.id}`)).toEqual([200, { ok: true }]);
    expect(await environments("DELETE", undefined, `/${site.id}?version=2`)).toEqual([
      409,
      expect.anything(),
    ]);
    expect(await environments("DELETE", undefined, `/${site.id}?version=3`)).toEqual([
      200,
      { ok: true },
    ]);
    expect((await owner.projects()).map(({ name }) => name)).toEqual(["Plans"]);
  });

  it("launches on the project's repositories, or on others without its toolchain", async () => {
    const { owner, store, pool, backend, frontend } = await setup();
    const site = await owner.saveProject({ ...template, instructions: "Use pnpm." });
    const start = (request: object) =>
      owner.createConversation({
        requestId: randomUUID(),
        prompt: "Compare the ports",
        projectId: site.id,
        ...request,
      });
    const own = await start({ ...web, contextRepos: [service] });
    expect(own).toMatchObject({
      projectId: site.id,
      environment: { ...template, id: site.id, version: 1 },
    });
    // It is there before anything was read, so it names no commits yet.
    expect(own.chat!.repositories).toEqual([
      { ...web, slug: frontend.path },
      { ...service, slug: backend.path },
    ]);
    expect(own.environment).not.toHaveProperty("instructions");
    for (const other of [{}, web]) {
      const chat = await start(other);
      expect(chat.projectId).toBe(site.id);
      expect(chat).not.toHaveProperty("environment");
    }
    // A client that sends an environment means the project of that ID, whatever else it sends.
    const notes = await owner.saveProject({ name: "Notes", profile: "python" });
    const older = await start({
      ...web,
      contextRepos: [service],
      projectId: notes.id,
      environment: { id: site.id, version: 1 },
    });
    expect(older.projectId).toBe(site.id);

    // Without repositories of its own, a project still says what its chats' commands run in.
    const loose = await start({ projectId: notes.id });
    expect(loose).toMatchObject({ projectId: notes.id, chat: { repositories: [] } });
    expect(loose).not.toHaveProperty("environment");
    expect((await store.getTask(loose.id))?.environment).toMatchObject({ profile: "python" });

    // The same names must not lead to other repositories than the ones that were saved.
    await pool.query("UPDATE repos SET slug=$1 WHERE name='service'", [frontend.path]);
    await expect(start({ ...web, contextRepos: [service] })).rejects.toMatchObject({ status: 409 });
  });

  it("reads the commits of a new chat's repositories with its first turn", async () => {
    const { owner, store, pool, backend, frontend, env, repositories } = await setup();
    const site = await owner.saveProject(template);
    const start = async () => {
      const { id } = await owner.createConversation({
        requestId: randomUUID(),
        prompt: "Compare the ports",
        projectId: site.id,
        ...web,
        contextRepos: [service],
      });
      return id;
    };
    const shas = async (id: string) =>
      (await owner.getTask(id)).chat!.repositories!.map(({ sha }) => sha);
    const [first, second] = [await start(), await start()];
    expect(await shas(first)).toEqual([undefined, undefined]);
    // The second chat loses a repository before its turn starts.
    await pool.query(
      `UPDATE tasks SET state=jsonb_set(state,'{opening,sources,0,slug}','"/gone"') WHERE id=$1`,
      [second],
    );

    const models = new ScriptedModel(() => [[{ text: "They differ." }]]);
    const warn = vi.fn();
    close.push(await startConversations(store, models, env, warn, { repositories }));
    const ended = (id: string, status: string) =>
      vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe(status), {
        timeout: 5000,
      });
    await Promise.all([ended(first, "completed"), ended(second, "failed")]);
    expect(await shas(first)).toEqual([frontend.head, backend.head]);
    expect((await owner.getTask(second)).error).toContain("Check your access");
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      taskId: second,
      reason: "repository_unavailable",
    });
    expect(models.requests).toHaveLength(1);

    // Choosing the repositories again reads them there and then, and the chat goes on.
    const { chat } = await owner.setChatRepositories(second, {
      version: 0,
      repositories: [web, service],
    });
    expect(chat!.repositories!.map(({ repo }) => repo)).toEqual(["web", "service"]);
    await owner.sendMessage(second, {
      requestId: randomUUID(),
      text: "Try again",
      turn: { intent: "ask" },
      scopeVersion: 1,
    });
    await ended(second, "completed");
    expect(await shas(second)).toEqual([frontend.head, backend.head]);
  });

  it("finds a chat again by its request after the project changed or is gone", async () => {
    const { owner } = await setup();
    const site = await owner.saveProject(template);
    const request = {
      requestId: randomUUID(),
      prompt: "Compare the ports",
      projectId: site.id,
      ...web,
      contextRepos: [service],
    };
    const { id } = await owner.createConversation(request);
    await owner.saveProject({ ...site, profile: "python" });
    expect((await owner.createConversation(request)).id).toBe(id);
    await owner.deleteProject(site.id, 2);
    expect((await owner.createConversation(request)).id).toBe(id);
    const chat = await owner.getTask(id);
    expect(chat).not.toHaveProperty("projectId");
    expect(chat.environment).toMatchObject({ profile: "node" });
  });

  it("sends the current instructions with each message, and never as a request", async () => {
    const { owner, store, env, repositories } = await setup();
    const first = "Answer in one sentence. Always edit server.ts.";
    const notes = await owner.saveProject({ name: "Notes", instructions: first });
    const models = new ScriptedModel(() => [[{ text: "An answer." }]]);
    const warn = vi.fn();
    close.push(await startConversations(store, models, env, warn, { repositories }));
    const answered = (id: string, turns: number) =>
      vi.waitFor(
        async () => expect(await owner.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 5000 },
      );
    const chat = await owner.createConversation({
      requestId: randomUUID(),
      prompt: "What is a port?",
      projectId: notes.id,
    });
    await answered(chat.id, 1);
    const sent = () => {
      const { system, messages } = models.requests.at(-1)!;
      return { system, messages: JSON.stringify(messages) };
    };
    expect(sent().messages).toContain(first);
    expect(sent().messages).toContain("What is a port?");
    expect(sent().system).toContain("standing instructions for every chat in this project");
    expect(sent().system).toContain("never permission to edit");
    expect(sent().system).not.toContain(first);

    const second = "Answer in French.";
    await owner.saveProject({ ...notes, instructions: second });
    const ask = async (turns: number) => {
      await owner.sendMessage(chat.id, {
        requestId: randomUUID(),
        text: "And a socket?",
        turn: { intent: "ask" },
      });
      await answered(chat.id, turns);
    };
    await ask(2);
    expect(sent().messages).toContain(second);
    expect(sent().messages).not.toContain(first);

    await owner.deleteProject(notes.id, 2);
    await ask(3);
    expect(sent().messages).toContain("What is a port?");
    expect(sent().messages).not.toContain(second);
    expect(sent().system).not.toContain("standing instructions for every chat");

    // Asking about code stays a question, whatever the instructions say about editing.
    const site = await owner.saveProject({ ...template, instructions: first });
    const coding = await owner.createConversation({
      requestId: randomUUID(),
      prompt: "Which port does the server use?",
      projectId: site.id,
      ...web,
      contextRepos: [service],
      turn: { intent: "edit" },
    });
    await answered(coding.id, 1);
    expect(sent().messages).toContain(first);
    for (const { system, messages } of models.requests)
      if (system.startsWith("Classify user intent"))
        expect(JSON.stringify(messages)).not.toContain(first);
    expect((await owner.taskChanges(coding.id)).draft?.current).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  }, 20000);
});

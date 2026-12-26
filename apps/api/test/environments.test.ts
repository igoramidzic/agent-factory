import { randomUUID } from "node:crypto";
import { createClient, listAllEvents } from "@af/client/browser";
import {
  loadEnv,
  managedWorkspaceRoute,
  saveEnvironmentSchema,
  type ExecutionUpdate,
  type WorkspaceRoute,
} from "@af/core";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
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

async function setup(executionEnabled = true, maxActiveTasks?: number, extra?: string) {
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
    AF_CHAT_SHELL: String(executionEnabled),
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
    maxActiveTasks,
    taskModels: { available: ["standard", "deep"], default: "standard" },
    chat: {
      shell: executionEnabled,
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
  const client = async (name: string) => {
    const token = generateToken();
    const user = (await store.findUserByEmail(name + "@example.com"))!;
    await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
    return createClient({ token, baseUrl });
  };
  return {
    store,
    titleModel,
    pool,
    backend,
    frontend,
    owner: await client("owner"),
    admin: await client("admin"),
    env,
    repositories,
    discovery,
  };
}

it("accepts only supported dependency policies and no user-defined hosts", () => {
  for (const dependencyAccess of ["offline", "approved", "public", undefined])
    expect(saveEnvironmentSchema.safeParse({ ...template, dependencyAccess }).success).toBe(true);
  for (const dependencyAccess of [null, "internet", "example.org", ["approved"]])
    expect(saveEnvironmentSchema.safeParse({ ...template, dependencyAccess }).success).toBe(false);
  expect(saveEnvironmentSchema.safeParse({ ...template, domains: ["example.org"] }).success).toBe(
    false,
  );
});

describe.skipIf(!hasTestDatabase)("Personal environments", () => {
  it("resolves the legacy workspace once and refuses unsupported destinations before queueing", async () => {
    const { owner, admin } = await setup();
    expect((await owner.catalog()).workspaceRoutes).toEqual([managedWorkspaceRoute]);
    const input = { requestId: randomUUID(), prompt: "Inspect the ports", ...web };
    const chat = await owner.createConversation(input);
    expect(chat.workspaceRoute).toEqual(managedWorkspaceRoute);
    const explicit = { ...input, workspaceRoute: managedWorkspaceRoute };
    expect((await owner.createConversation(explicit)).id).toBe(chat.id);
    await expect(owner.createTask(explicit)).rejects.toMatchObject({ status: 400 });
    for (const route of [
      null,
      { target: "device", strategy: "worktree" },
      { target: "managed", strategy: "checkout" },
      { ...managedWorkspaceRoute, device: "unpaired" },
    ]) {
      await expect(
        owner.createConversation({ ...input, workspaceRoute: route as WorkspaceRoute }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect((await owner.listTasks()).tasks).toMatchObject([
      { id: chat.id, workspaceRoute: managedWorkspaceRoute },
    ]);
    await expect(admin.getTask(chat.id)).rejects.toMatchObject({ status: 404 });
  });

  it("allows an older client to rename an environment", async () => {
    const { owner } = await setup();
    const offline = await owner.saveEnvironment({ ...template, dependencyAccess: "offline" });
    const renamed = await owner.saveEnvironment({
      ...template,
      id: offline.id,
      version: offline.version,
      name: "Storefront",
    });
    expect(renamed).toEqual({ ...offline, name: "Storefront", version: 2 });
    expect(await owner.environments()).toEqual([renamed]);
  });

  it("accepts old dependency settings without storing them on environments or chats", async () => {
    const { owner, admin } = await setup();
    const offline = await owner.saveEnvironment({ ...template, dependencyAccess: "offline" });
    expect(offline.dependencyAccess).toBeUndefined();
    expect(await owner.environments()).toEqual([offline]);
    expect(await admin.environments()).toEqual([]);
    await expect(
      admin.saveEnvironment({ ...offline, dependencyAccess: "approved" }),
    ).rejects.toMatchObject({ status: 404 });
    const conversation = { ...web, contextRepos: [service], prompt: "Compare" };
    const chat = await owner.createConversation({
      ...conversation,
      requestId: randomUUID(),
      environment: { id: offline.id, version: offline.version },
    });
    await expect(admin.getTask(chat.id)).rejects.toMatchObject({ status: 404 });
    const approved = await owner.saveEnvironment({ ...offline, dependencyAccess: "approved" });
    expect(approved).toEqual({ ...offline, version: 2 });
    expect(await owner.environments()).toEqual([approved]);
    const unchanged = await owner.saveEnvironment({
      ...template,
      id: approved.id,
      version: approved.version,
    });
    expect(unchanged.dependencyAccess).toBeUndefined();
    expect((await owner.getTask(chat.id)).environment).toEqual(offline);
    const enabled = await owner.saveEnvironment({ ...unchanged, dependencyAccess: "public" });
    const next = await owner.createConversation({
      ...conversation,
      requestId: randomUUID(),
      environment: { id: enabled.id, version: enabled.version },
    });
    expect(next.environment?.dependencyAccess).toBeUndefined();
    expect((await owner.getTask(chat.id)).environment).toEqual(offline);
    const normal = await owner.createConversation({ ...conversation, requestId: randomUUID() });
    expect(normal.chat?.repositories).toHaveLength(2);
    for (const repo of normal.chat!.repositories!) expect(repo).not.toHaveProperty("sha");
  });

  it("keeps a chat's launch settings but not a copy of the notes when the template changes", async () => {
    const { owner } = await setup();
    const instructions = "Use the offline test fixture.";
    await expect(
      owner.saveEnvironment({ ...template, instructions: "a".repeat(16001) }),
    ).rejects.toMatchObject({ status: 400 });
    const env = await owner.saveEnvironment({ ...template, instructions });
    expect((await owner.environments())[0]?.instructions).toBe(instructions);
    const chat = await owner.createConversation({
      ...service,
      contextRepos: [web],
      requestId: randomUUID(),
      prompt: "List the steps",
      environment: { id: env.id, version: env.version },
    });
    const updated = await owner.saveEnvironment({ ...template, id: env.id, version: env.version });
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
    await expect(owner.saveEnvironment({ ...template, repositories: [] })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      owner.saveEnvironment({ ...template, repositories: [web, web] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      owner.saveEnvironment({ ...template, repositories: [{ ...web, repo: "unknown" }] }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(owner.saveEnvironment({ ...template, version: 1 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      owner.saveEnvironment({ ...template, ...{ image: "untrusted" } }),
    ).rejects.toMatchObject({ status: 400 });
    const saved = await owner.saveEnvironment({ ...template, name: "  Website  " });
    expect(saved).toEqual({ ...template, id: saved.id, version: 1 });
    expect(await owner.environments()).toEqual([saved]);
    await expect(owner.saveEnvironment({ ...template, name: "website" })).rejects.toMatchObject({
      status: 409,
    });
    expect(await admin.environments()).toEqual([]);
    await expect(admin.saveEnvironment(saved)).rejects.toMatchObject({ status: 404 });
    await expect(admin.deleteEnvironment(saved.id, saved.version)).rejects.toMatchObject({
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
      owner.saveEnvironment({ ...saved, profile: "dotnet" }),
      owner.saveEnvironment({ ...saved, profile: "python" }),
    ]);
    expect(updates.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(updates.find((r) => r.status === "rejected")?.reason).toMatchObject({ status: 409 });
    const [changed] = await owner.environments();
    expect(changed).toMatchObject({ id: saved.id, version: 2 });
    await expect(owner.createConversation(start)).rejects.toMatchObject({ status: 409 });
    await expect(owner.deleteEnvironment(saved.id, 1)).rejects.toMatchObject({ status: 409 });
    await pool.query("UPDATE repos SET slug=$1 WHERE name='service'", [frontend.path]);
    await expect(
      owner.createConversation({ ...start, environment: { ...environment, version: 2 } }),
    ).rejects.toMatchObject({ status: 409 });
    await pool.query("UPDATE repos SET active=false WHERE name='web'");
    await expect(owner.saveEnvironment(changed!)).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.createConversation({ ...start, environment: { ...environment, version: 2 } }),
    ).rejects.toMatchObject({ status: 403 });
    await owner.deleteEnvironment(saved.id, 2);
    expect(await owner.environments()).toEqual([]);
  });

  it("accepts only an explicit preparation request and distinguishes retries from a normal chat", async () => {
    const { owner, store, titleModel } = await setup();
    const { id, version } = await owner.saveEnvironment(template);
    const request = {
      ...service,
      contextRepos: [web],
      requestId: randomUUID(),
      environment: { id, version },
      prepareEnvironment: true as const,
      prompt: "Prepare this environment",
    };
    await expect(
      owner.createConversation({ ...request, environment: undefined }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      owner.createConversation({ ...request, prompt: "Edit my files" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      owner.createConversation({ ...request, turn: { intent: "ask" } }),
    ).rejects.toMatchObject({ status: 400 });
    const chat = await owner.createConversation(request);
    expect(titleModel).not.toHaveBeenCalled();
    expect(chat.title).toBe("Prepare Website · service");
    expect((await store.getTask(chat.id))?.options.prepareEnvironment).toBe(true);
    expect((await owner.createConversation(request)).id).toBe(chat.id);
    await expect(
      owner.createConversation({ ...request, prepareEnvironment: undefined }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("prevents preparation on a read-only conversation service", async () => {
    const { owner } = await setup(false);
    const { id, version } = await owner.saveEnvironment(template);
    await expect(
      owner.createConversation({
        ...service,
        contextRepos: [web],
        requestId: randomUUID(),
        environment: { id, version },
        prepareEnvironment: true,
        prompt: "Prepare this environment",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it.each([
    ["python", "warm", "Reused a prepared workspace"],
    ["dotnet", "cold", "Prepared a fresh workspace"],
    ["rust", "warm", "Reused a prepared workspace"],
    ["go", "cold", "Prepared a fresh workspace"],
    ["node", "setup", "Setup failed."],
    ["auto", "nonzero", "Preparation failed."],
  ] as const)(
    "prepares %s without inference, records %s and continues normally",
    async (profile, mode, summary) => {
      const { owner, store, backend, env, repositories } = await setup();
      const saved = await owner.saveEnvironment({ ...template, profile });
      const { id } = await owner.createConversation({
        ...service,
        contextRepos: [web],
        requestId: randomUUID(),
        environment: { id: saved.id, version: saved.version },
        prepareEnvironment: true,
        prompt: "Prepare this environment",
      });
      const models = new ScriptedModel(() => [[{ text: "A normal answer." }]]);
      const warn = vi.fn();
      const start = () => startConversations(store, models, env, warn, repositories);
      const stop = await start();
      close.push(stop);
      const limits = { max: 1, perUser: 1, environments: true };
      const claim = await vi.waitFor(
        async () => {
          const execution = (await store.claimWork("worker", 30000, limits))?.execution;
          if (!execution) throw Error("Waiting for preparation");
          return execution;
        },
        { timeout: 5000 },
      );
      expect(claim).toMatchObject({
        toolCallId: "prepare-environment",
        environment: saved,
        repo: { name: service.repo, readOnly: true },
      });
      expect(claim.operation.command).toContain(
        profile === "python"
          ? "python3 --version"
          : profile === "dotnet"
            ? "dotnet --version"
            : profile === "rust"
              ? "cargo --version"
              : profile === "go"
                ? "go version"
                : "node --version",
      );
      expect(models.requests).toHaveLength(0);
      // Clear service state while the isolated worker owns the execution.
      await stop();
      close.pop();
      const update = async (change: ExecutionUpdate) =>
        expect(await store.executionUpdate(id, "worker", claim.lease, change)).toBe("ok");
      if (mode === "warm") await update({ phase: "reused" });
      else {
        await update({ phase: "checkout" });
        await update({ phase: "setup" });
      }
      if (mode !== "setup") await update({ phase: "running", actualSha: backend.head });
      await update({
        phase: "finish",
        result: {
          durationMs: 1,
          exitCode: mode === "nonzero" ? 1 : 0,
          truncated: false,
          warm: mode === "warm",
          actualSha: backend.head,
          timing: {},
          stdout: "",
          stderr: "",
          ...(mode === "setup" && {
            failure: "setup",
            setupFailure: { reason: "metadata", dependency: "vitest" },
          }),
        },
      });
      close.push(await start());
      const wait = () =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
          timeout: 5000,
        });
      await wait();
      expect(models.requests).toHaveLength(0);
      const events = await listAllEvents(owner, id);
      const completion = events.findLast((e) => e.type === "task.completed")?.payload;
      expect(completion?.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
      expect(completion?.summary).toContain(summary);
      expect(
        events.filter((e) => e.type === "execution" && e.payload.phase === "requested"),
      ).toHaveLength(1);
      await owner.sendMessage(id, {
        requestId: randomUUID(),
        text: "What is the server port?",
        turn: { intent: "ask" },
      });
      await wait();
      expect(models.requests).toHaveLength(1);
      expect(JSON.stringify(models.requests[0]!.messages)).toContain("What is the server port?");
      expect(warn).not.toHaveBeenCalled();
    },
    20000,
  );

  it("starts a linked edit per target from one pinned set and deduplicates concurrent retries", async () => {
    const { owner, admin, pool, store, backend, frontend, env, repositories, titleModel } =
      await setup(true, 2);
    await pool.query("UPDATE repos SET read_only=false");
    const saved = await owner.saveEnvironment(template);
    const request = {
      ...web,
      environment: { id: saved.id, version: saved.version },
      contextRepos: [service],
      editRepos: [service],
      turn: { intent: "edit" as const },
      prompt: "Change both server and client ports to 5000",
      requestId: randomUUID(),
    };
    const [root, retry] = await Promise.all([
      owner.createConversation(request),
      owner.createConversation(request),
    ]);
    expect(retry.id).toEqual(root.id);
    expect(titleModel).not.toHaveBeenCalled();
    expect((await owner.listTasks()).tasks).toHaveLength(2);
    const links = root.environmentThreads!;
    expect(links).toMatchObject([{ ...web, taskId: root.id }, service]);
    const sibling = await owner.getTask(links[1]!.taskId);
    expect(sibling).toMatchObject({
      workspaceRoute: managedWorkspaceRoute,
      prompt: request.prompt,
      environment: saved,
      environmentThreads: links,
      repo: service.repo,
      chat: { edit: true, repositories: [service, web] },
    });
    expect(root.chat?.repositories).toMatchObject([web, service]);
    expect(await store.getTask(root.id)).toMatchObject({
      workspaceRoute: managedWorkspaceRoute,
      state: { baseSha: frontend.head },
      options: { contextRepos: [{ revision: { sha: backend.head } }] },
    });
    expect(await store.getTask(sibling.id)).toMatchObject({
      workspaceRoute: managedWorkspaceRoute,
      state: { baseSha: backend.head },
      options: { contextRepos: [{ revision: { sha: frontend.head } }] },
    });
    await expect(admin.getTask(sibling.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      owner.createConversation({ ...request, editRepos: undefined }),
    ).rejects.toMatchObject({ status: 409 });
    const models = new ScriptedModel((_, __, call) => {
      if (call.system.startsWith("Classify user intent")) return [[{ text: "EDIT" }]];
      const frontend = call.system.includes('working repository is "DEV/web"');
      return [
        [
          {
            tool: "edit_files",
            input: {
              edits: [
                {
                  action: "replace",
                  path: frontend ? "app.ts" : "server.ts",
                  old_text: frontend ? "8000" : "3000",
                  new_text: "5000",
                },
              ],
            },
          },
        ],
      ];
    });
    const warn = vi.fn();
    close.push(
      await startConversations(
        store,
        models,
        { ...env, AF_CONVERSATION_MAX: 1 },
        warn,
        repositories,
      ),
    );
    await vi.waitFor(
      async () =>
        expect(
          (
            await pool.query(
              "SELECT id FROM tasks WHERE execution_id IS NOT NULL AND status='queued'",
            )
          ).rows,
        ).toHaveLength(2),
      { timeout: 6000 },
    );
    for (const target of [web, service]) {
      const call = models.requests.find((c) =>
        c.system.includes('working repository is "DEV/' + target.repo + '"'),
      );
      expect(JSON.stringify(call?.messages)).toContain(request.prompt);
      const claim = (await store.claimWork(randomUUID(), 30000, {
        max: 2,
        perUser: 2,
      }))!.execution!;
      const path = claim.repo.name === web.repo ? "app.ts" : "server.ts";
      expect(claim.proposal?.files).toMatchObject([{ path }]);
      expect(claim.proposal?.files[0]?.after).toContain("5000");
    }
    expect(warn).not.toHaveBeenCalled();
  }, 20000);
  it("rejects partial, read-only and over-quota groups atomically", async () => {
    const { owner, pool } = await setup(true, 1);
    const saved = await owner.saveEnvironment(template);
    const request = {
      ...web,
      contextRepos: [service],
      editRepos: [service],
      environment: { id: saved.id, version: saved.version },
      prompt: "Update each project",
      requestId: randomUUID(),
      turn: { intent: "edit" as const },
    };
    await expect(owner.createConversation(request)).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.createConversation({ ...request, ...service, contextRepos: [web], editRepos: [web] }),
    ).rejects.toMatchObject({ status: 403 });
    await pool.query("UPDATE repos SET read_only=false");
    for (const changed of [
      { editRepos: [service, service] },
      { editRepos: [web] },
      { editRepos: [] },
      { baseBranch: "main" },
      { turn: { intent: "ask" as const } },
      {
        turn: { intent: "edit" as const, attachment: { kind: "excerpt" as const, text: "extra" } },
      },
      { environment: undefined },
      { contextRepos: undefined },
    ])
      await expect(owner.createConversation({ ...request, ...changed })).rejects.toMatchObject({
        status: 400,
      });
    await expect(owner.createConversation(request)).rejects.toMatchObject({ status: 429 });
    expect((await owner.listTasks()).tasks).toEqual([]);
    const single = await owner.createConversation({ ...request, editRepos: undefined });
    expect(single.environmentThreads).toBeUndefined();
  }, 15000);
  it("groups preparation and filters deleted threads from requester links", async () => {
    const { owner, pool, store } = await setup();
    await pool.query("UPDATE repos SET read_only=false");
    const { id, version } = await owner.saveEnvironment(template);
    const launch = {
      ...service,
      contextRepos: [web],
      editRepos: [web],
      prepareEnvironment: true as const,
      prompt: "Prepare this environment",
      environment: { id, version },
      requestId: randomUUID(),
    };
    const root = await owner.createConversation(launch);
    const links = root.environmentThreads!;
    expect(links).toMatchObject([service, web]);
    for (const link of links)
      expect((await store.getTask(link.taskId))?.options.prepareEnvironment).toBe(true);
    await owner.deleteTask(root.id);
    expect((await owner.getTask(links[1]!.taskId)).environmentThreads).toEqual(links.slice(1));
    await expect(owner.createConversation(launch)).rejects.toMatchObject({ status: 409 });
    expect((await owner.listTasks()).tasks).toHaveLength(1);
  });

  it("reads a third repository without changing the saved environment or its two pins", async () => {
    const shared = await createGitFixture({ "app.ts": "export const port = 9000;\n" });
    close.push(() => shared.cleanup());
    const { owner, admin, store, pool, env, repositories, discovery } = await setup(
      true,
      undefined,
      shared.path,
    );
    const saved = await owner.saveEnvironment(template);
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
        { tool: "context_1_read_file", input: { path: "server.ts" } },
        { tool: "other_read_file", input: { repository: "DEV/shared", path: "app.ts" } },
      ],
      [
        {
          text: "They differ.\nAF_SOURCES: app.ts:1 DEV/service//server.ts:1 DEV/shared//app.ts:1",
        },
      ],
    ]);
    close.push(
      await startConversations(store, models, env, vi.fn(), repositories, undefined, discovery),
    );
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
    expect(await owner.environments()).toEqual([saved]);
    await pool.query("UPDATE repos SET active=false WHERE name='shared'");
    await expect(owner.taskSource(chat.id, result.seq, 2)).rejects.toMatchObject({ status: 404 });
  });

  it("pins both repos, uses the chosen target and supplies the original snapshot through publication", async () => {
    const { owner, admin, store, backend, frontend, env, repositories, titleModel } = await setup();
    const saved = await owner.saveEnvironment({ ...template, dependencyAccess: "offline" });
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
    const next = await owner.saveEnvironment({
      ...saved,
      profile: "python",
      repositories: [service],
    });
    await expect(
      owner.createConversation({ ...request, environment: { id: next.id, version: next.version } }),
    ).rejects.toMatchObject({ status: 409 });
    await owner.deleteEnvironment(next.id, next.version);
    expect(await owner.createConversation(request)).toMatchObject({
      id: chat.id,
      environment: saved,
    });
    await expect(
      owner.createConversation({ ...request, requestId: randomUUID() }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await owner.listTasks()).tasks).toMatchObject([{ id: chat.id, environment: saved }]);

    const models = new ScriptedModel((_, __, request) =>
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
    const stop = await startConversations(store, models, env, vi.fn(), repositories);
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
      workspaceRoute: managedWorkspaceRoute,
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
      workspaceRoute: managedWorkspaceRoute,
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
      [{ name: "New", ...{ image: "untrusted" } }, 400],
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
    const { owner } = await setup();
    const notes = await owner.saveProject({ name: "Notes" });
    const site = await owner.saveProject({ ...template, instructions: "Use pnpm." });
    const known = { ...template, instructions: "Use pnpm.", id: site.id, version: 1 };
    expect(await owner.environments()).toEqual([known]);
    expect(await owner.saveEnvironment({ ...known, name: "Shop" })).toEqual({
      ...known,
      name: "Shop",
      version: 2,
    });
    expect((await owner.projects())[1]).toEqual({ ...site, name: "Shop", version: 2 });

    expect(await owner.chatProjects()).toEqual({
      projects: [
        { id: notes.id, name: "Notes" },
        { id: site.id, name: "Shop" },
      ],
    });
    await owner.saveChatProject({ id: site.id, name: "Storefront" });
    expect((await owner.projects())[1]).toEqual({ ...site, name: "Storefront", version: 3 });
    await owner.deleteChatProject(notes.id);
    expect(await owner.projects()).toHaveLength(1);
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

    await pool.query("UPDATE repos SET read_only=false");
    const linked = await start({
      ...web,
      contextRepos: [service],
      editRepos: [service],
      turn: { intent: "edit" },
    });
    expect(linked.environmentThreads).toMatchObject([web, service]);
    await expect(
      start({
        ...web,
        projectId: notes.id,
        contextRepos: [service],
        editRepos: [service],
        prepareEnvironment: true,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // The same names must not lead to other repositories than the ones that were saved.
    await pool.query("UPDATE repos SET slug=$1 WHERE name='service'", [frontend.path]);
    await expect(start({ ...web, contextRepos: [service] })).rejects.toMatchObject({ status: 409 });
  });

  it("reads the commits of a new chat's repositories with its first turn", async () => {
    const { owner, store, pool, backend, frontend, env, repositories } = await setup();
    const site = await owner.saveProject(template);
    const start = async () => {
      const { id } = await owner.createConversation({
        ...{ requestId: randomUUID(), prompt: "Compare the ports", projectId: site.id },
        ...{ ...web, contextRepos: [service] },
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
    close.push(await startConversations(store, models, env, warn, repositories));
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
      ...{ requestId: randomUUID(), text: "Try again" },
      ...{ turn: { intent: "ask" }, scopeVersion: 1 },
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
    close.push(await startConversations(store, models, env, warn, repositories));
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

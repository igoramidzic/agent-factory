import { randomUUID } from "node:crypto";
import { createClient } from "@af/client/browser";
import {
  createConversationSchema,
  loadEnv,
  runConversation,
  type RepositoryAccess,
} from "@af/core";
import { commitToFixture, createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

const web = { tla: "DEV", repo: "storefront" };
const service = { tla: "DEV", repo: "billing" };
const setup = {
  requestId: randomUUID(),
  ...web,
  contextRepos: [service],
  setupEnvironment: true as const,
  prompt: "Set up this project",
};
const suggestion = "Setup notes: Run npm test for the storefront.\nRecommended profile: Automatic";

it("keeps setup distinct from preparation, edits and unpinned project selection", () => {
  expect(createConversationSchema.parse(setup)).toEqual(setup);
  // Clients from before projects send this one.
  const older = { ...setup, prompt: "Set up this environment" };
  expect(createConversationSchema.parse(older)).toEqual(older);
  for (const extra of [
    { repo: undefined },
    { tla: undefined },
    { repo: "gitlab:group/other" },
    { prompt: "Make these changes" },
    { turn: { intent: "edit" } },
    { prepareEnvironment: true },
    { environment: { id: randomUUID(), version: 1 } },
    { editRepos: [service] },
    { baseBranch: "other" },
  ])
    expect(createConversationSchema.safeParse({ ...setup, ...extra }).success).toBe(false);
});

function source(files: Record<string, string>): RepositoryAccess {
  const revision = { sha: "a".repeat(40), ref: "main", provider: "git" as const };
  const entries = Object.keys(files).map((path, i) => ({
    path,
    mode: "100644",
    id: String(i + 1).padStart(40, "0"),
  }));
  return {
    authorize: async () => {},
    resolve: async () => revision,
    open: async () => ({
      revision,
      tree: async () => ({ entries, truncated: false }),
      blob: async (id) => Buffer.from(files[entries.find((e) => e.id === id)!.path]!),
    }),
  };
}

it("grounds setup in each selected project before inference and exposes only source reads", async () => {
  const models = new ScriptedModel(() => [[{ text: suggestion }]]);
  const input = {
    model: models.languageModel("chat"),
    setupEnvironment: "DEV/storefront",
    prompt: setup.prompt,
    history: null,
    intent: "ask" as const,
    onText: async () => {},
    signal: AbortSignal.timeout(10000),
    repository: source({
      ...Object.fromEntries(
        Array.from({ length: 120 }, (_, i) => ["documentation-" + i + ".md", ""]),
      ),
      "package.json": '{"scripts":{"test":"vitest run"}}',
      "package-lock.json": "{}",
      "README.md": "password: private-sentinel",
    }),
    contextRepositories: [
      {
        name: "DEV/billing",
        repository: source({
          "requirements.txt": "pytest==8.1",
          "poetry.lock": "",
          ".env": "private-sentinel",
        }),
      },
      {
        name: "DEV/backend",
        repository: source({ "App.csproj": "<Project>Example.SDK</Project>" }),
      },
    ],
    execution: { enabled: true, turn: 1, receipts: [] },
  };
  const answer = await runConversation(input);
  expect(answer.text).toBe(suggestion);
  expect(answer.citations?.map((c) => c.path)).toEqual([
    "package.json",
    "requirements.txt",
    "App.csproj",
  ]);
  const request = models.requests[0]!;
  expect(request.system).toContain("Setup notes: ");
  expect(request.system).toContain("Recommended profile: Automatic");
  expect(request.system).toContain("Never request secrets");
  const names = request.tools.map((t) => t.name);
  expect(names).toContain("context_2_read_file");
  expect(names).not.toContain("edit_files");
  expect(names).not.toContain("run_command");
  expect(names).not.toContain("submit_plan");
  const text = JSON.stringify(request.messages);
  for (const term of [
    "DEV/storefront",
    "vitest run",
    "package-lock.json",
    "pytest==8.1",
    "poetry.lock",
    "Example.SDK",
  ])
    expect(text).toContain(term);
  expect(text).not.toContain("private-sentinel");
  await expect(runConversation({ ...input, intent: "edit" })).rejects.toThrow("read-only");
  const notes = "Use npm test in the frontend.";
  const normal = await runConversation({
    ...input,
    setupEnvironment: undefined,
    projectInstructions: notes,
  });
  expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain(notes);
  expect(models.requests.at(-1)?.system).not.toContain(notes);
  expect(JSON.stringify(normal.messages)).not.toContain(notes);
});

it("withholds even single-repository setup advice when access changes during inference", async () => {
  const repository = source({ "package.json": "{}" });
  const models = new ScriptedModel(() => {
    repository.authorize = async () => {
      throw new Error("access revoked");
    };
    return [[{ text: suggestion }]];
  });
  const onText = vi.fn();
  await expect(
    runConversation({
      model: models.languageModel("chat"),
      setupEnvironment: "DEV/storefront",
      prompt: setup.prompt,
      repository,
      history: null,
      intent: "ask",
      onText,
      signal: AbortSignal.timeout(10000),
    }),
  ).rejects.toThrow(/unavailable/i);
  expect(onText).not.toHaveBeenCalled();
});

it.skipIf(!hasTestDatabase)(
  "pins all repositories for a private setup chat and preserves read-only follow-ups",
  async () => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const primary = await createGitFixture({ "package.json": '{"name":"original-storefront"}' });
    const extra = await createGitFixture({ "requirements.txt": "pytest==8.1\n" });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const repositories = conversationRepositories(store, env);
    const titleModel = vi.fn(async () => {
      throw new Error("Unexpected title request");
    });
    const app = await buildApp({
      store,
      titleModel,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      gitlabEnabled: false,
      storeDraft: store.taskDraft.bind(store),
      submitPublication: store.submitPublication.bind(store),
    });
    let stop: (() => Promise<void>) | undefined;
    try {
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
              members: ["owner@example.com"],
              submission: "members",
              repos: [primary, extra].map((fixture, i) => ({
                name: i ? service.repo : web.repo,
                slug: fixture.path,
                aliases: [],
                description: "",
                readOnly: false,
              })),
            },
          ],
        },
        { scmProvider: "git" },
      );
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      async function client(name: string) {
        const token = generateToken();
        const user = (await store.findUserByEmail(name + "@example.com"))!;
        await store.createApiToken({ userId: user.id, tokenHash: hashToken(token), name });
        return createClient({ baseUrl, token });
      }
      const owner = await client("owner");
      const admin = await client("admin");
      await expect(owner.createTask(setup)).rejects.toMatchObject({ status: 400 });
      await expect(
        owner.createConversation({ ...setup, contextRepos: [{ ...service, repo: "hidden" }] }),
      ).rejects.toMatchObject({ status: 403 });
      const task = await owner.createConversation(setup);
      expect(titleModel).not.toHaveBeenCalled();
      const { id } = task;
      expect(task).toMatchObject({
        setupEnvironment: true,
        title: "Set up storefront",
        chat: { intent: "ask", execute: false, edit: false, repositories: [web, service] },
      });
      const pins = [
        { ...web, sha: primary.head },
        { ...service, sha: extra.head },
      ];
      expect(task.chat?.repositories).toMatchObject(pins);
      expect(task.environment).toBeUndefined();
      expect(await store.getTask(id)).toMatchObject({
        options: { setupEnvironment: true, contextRepos: [{ revision: { sha: extra.head } }] },
        state: { baseSha: primary.head, pinnedConversation: true },
      });
      expect((await owner.createConversation(setup)).id).toBe(id);
      await expect(
        owner.createConversation({
          ...setup,
          setupEnvironment: undefined,
          turn: { intent: "ask" },
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(admin.getTask(id)).rejects.toMatchObject({ status: 404 });
      await expect(admin.listEvents(id)).rejects.toMatchObject({ status: 404 });
      await commitToFixture(extra, { "requirements.txt": "future-only==2" });
      await commitToFixture(primary, { "package.json": '{"name":"future-only"}' });
      const models = new ScriptedModel(() => [[{ text: suggestion }]]);
      stop = await startConversations(store, models, env, vi.fn(), repositories);
      const wait = () =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
          timeout: 9000,
        });
      await wait();
      expect((await owner.getTask(id)).chat?.repositories).toMatchObject(pins);
      await expect(
        owner.setChatRepositories(id, { version: 0, repositories: [web] }),
      ).rejects.toMatchObject({ status: 409 });
      for (const intent of ["plan", "edit"] as const)
        await expect(
          owner.sendMessage(id, { requestId: randomUUID(), text: "Change it", turn: { intent } }),
        ).rejects.toMatchObject({ status: 409 });
      await expect(
        owner.publication(id, { requestId: randomUUID(), action: "stop", id: randomUUID() }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        owner.draftAction(id, {
          requestId: randomUUID(),
          action: "discard",
          expectedRevision: null,
          expectedPartial: null,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await owner.sendMessage(id, {
        requestId: randomUUID(),
        text: "How can I check this?",
        turn: { intent: "ask" },
      });
      await wait();
      expect(models.requests).toHaveLength(2);
      for (const request of models.requests) {
        expect(request.system).toContain("Recommended profile:");
        const text = JSON.stringify(request.messages);
        expect(text).toContain("original-storefront");
        expect(text).toContain("pytest==8.1");
        expect(text).not.toContain("future-only");
        expect(request.tools.map((t) => t.name)).not.toContain("run_command");
      }
      expect(await owner.environments()).toEqual([]);
      expect(await store.claimNextTask("test-no-box", 120000)).toBeNull();
    } finally {
      await stop?.();
      await app.close();
      await extra.cleanup();
      await primary.cleanup();
      await db.cleanup();
    }
  },
  30000,
);

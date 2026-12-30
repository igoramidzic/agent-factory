import { randomUUID } from "node:crypto";
import {
  createConversationSchema,
  loadEnv,
  runConversation,
  type RepositoryAccess,
} from "@af/core";
import { commitToFixture, ScriptedModel } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";
import { loadCatalog, serve, signIn, testDatabase, testRepository } from "./fixture";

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

it("keeps setup distinct from edits and unpinned project selection", () => {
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
    { environment: { id: randomUUID(), version: 1 } },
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
  const repository = source({
    ...Object.fromEntries(
      Array.from({ length: 120 }, (_, i) => ["documentation-" + i + ".md", ""]),
    ),
    "package.json": '{"scripts":{"test":"vitest run"}}',
    "package-lock.json": "{}",
    "README.md": "password: private-sentinel",
  });
  const place = (folder: string, repository: RepositoryAccess) => ({
    id: folder,
    name: "DEV/" + folder,
    folder,
    repository,
  });
  const input = {
    model: models.languageModel("chat"),
    setupEnvironment: "DEV/storefront",
    prompt: setup.prompt,
    history: null,
    intent: "ask" as const,
    onText: async () => {},
    signal: AbortSignal.timeout(10000),
    repository,
    places: [
      place("backend", source({ "App.csproj": "<Project>Example.SDK</Project>" })),
      place(
        "billing",
        source({
          "requirements.txt": "pytest==8.1",
          "poetry.lock": "",
          ".env": "private-sentinel",
        }),
      ),
      place("storefront", repository),
    ],
    execution: { enabled: true, turn: 1, receipts: [] },
  };
  const answer = await runConversation(input);
  expect(answer.text).toBe(suggestion);
  expect(answer.citations?.map((c) => c.path)).toEqual([
    "App.csproj",
    "requirements.txt",
    "package.json",
  ]);
  const request = models.requests[0]!;
  expect(request.system).toContain("Setup notes: ");
  expect(request.system).toContain("Recommended profile: Automatic");
  expect(request.system).toContain("Never ask for .env files.");
  const names = request.tools.map((t) => t.name);
  expect(names).toContain("read_file");
  expect(names).not.toContain("edit_files");
  expect(names).not.toContain("run_command");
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
    const { store, pool } = await testDatabase();
    const primary = await testRepository({ "package.json": '{"name":"original-storefront"}' });
    const extra = await testRepository({ "requirements.txt": "pytest==8.1\n" });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const repositories = conversationRepositories(store, env);
    const titleModel = vi.fn(async () => {
      throw new Error("Unexpected title request");
    });
    const baseUrl = await serve(store, {
      titleModel,
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      gitlabEnabled: false,
    });
    await loadCatalog(pool, {
      defaults: { scmProvider: "git" },
      users: [
        { name: "owner", email: "owner@example.com" },
        { name: "admin", email: "admin@example.com", admin: true },
      ],
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          members: ["owner@example.com"],
          repos: [
            { name: web.repo, slug: primary.path },
            { name: service.repo, slug: extra.path },
          ],
        },
      ],
    });
    const owner = await signIn(store, baseUrl, "owner@example.com");
    const admin = await signIn(store, baseUrl, "admin@example.com");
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
    onTestFinished(await startConversations(store, models, env, vi.fn(), { repositories }));
    const wait = () =>
      vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
        timeout: 9000,
      });
    await wait();
    expect((await owner.getTask(id)).chat?.repositories).toMatchObject(pins);
    await expect(
      owner.setChatRepositories(id, { version: 0, repositories: [web] }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      owner.sendMessage(id, {
        requestId: randomUUID(),
        text: "Change it",
        turn: { intent: "edit" },
      }),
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
    expect(await owner.projects()).toEqual([]);
  },
  30000,
);

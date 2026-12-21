import { randomUUID } from "node:crypto";
import { buildApp } from "@af/api";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { conversationEventSchema, createClient, listAllEvents } from "@af/client/browser";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { startConversations } from "../../api/src/conversations";
import { conversationDiscovery } from "../../api/src/discovery";
import { conversationRepositories } from "../../api/src/repositories";
import { executionWorker } from "../src/execution";
import { createSandboxProvider } from "../src/providers";
import { publicationFixture } from "./publication-fixture";

it.skipIf(!hasTestDatabase || !process.env.AF_TEST_SANDBOX_RUNTIME)(
  "compares repositories before selection, then edits, tests and publishes only the chosen repository in the same chat",
  async ({ onTestFinished }) => {
    const f = await publicationFixture();
    onTestFinished(() => f.cleanup());
    const { store, owner, repo, env, remote } = f;
    env.AF_GITHUB_ENABLED = false;
    const other = await createGitFixture({ "script.sh": "two\n" });
    onTestFinished(() => other.cleanup());
    await f.pool.query(
      "INSERT INTO repos(tla_id,name,slug,scm_provider,read_only) VALUES ($1,'reference',$2,'git',true)",
      [repo.tlaId, other.path],
    );
    const repositories = conversationRepositories(store, env);
    const discovery = conversationDiscovery(store, env, repositories);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      executionEnabled: true,
      editingEnabled: true,
      privateRepositories: repositories,
      discovery,
      storeDraft: store.taskDraft.bind(store),
      submitPublication: store.submitPublication.bind(store),
      publicationProviders: ["git"],
    });
    onTestFinished(() => app.close());
    const token = generateToken();
    await store.createApiToken({
      userId: owner.id,
      name: "discovery",
      tokenHash: hashToken(token),
    });
    const api = createClient({ token, baseUrl: await app.listen({ host: "127.0.0.1", port: 0 }) });
    const path = "script.sh";
    const command = "grep -qx two script.sh && node --test example.test.cjs";
    const models = new ScriptedModel((_, __, request) => {
      if (request.tools.some((t) => t.name === "select_repository"))
        return [[{ tool: "select_repository", input: { name: "demo" } }]];
      if (request.tools.some((t) => t.name === "prepare_publication"))
        return [
          [
            {
              tool: "prepare_publication",
              input: {
                message: "Match reference script",
                title: "Match script",
                body: "Updated script.",
              },
            },
          ],
          [{ text: "Preparing the branch for review." }],
        ];
      if (request.system.startsWith("Classify user intent"))
        return [
          [{ text: "EDIT" }],
          [{ tool: "run_command", input: { command, cwd: ".", timeoutSeconds: 30 } }],
          [{ text: "Updated and tested." }],
        ];
      if (request.tools.some((t) => t.name === "edit_files"))
        return [
          [
            {
              tool: "edit_files",
              input: { edits: [{ action: "replace", path, old_text: "one", new_text: "two" }] },
            },
          ],
        ];
      return [
        [{ tool: "search_repositories", input: { query: "", offset: 0 } }],
        ["DEV/reference", "DEV/demo"].map((repository) => ({
          tool: "read_file",
          input: { repository, path, startLine: 1, endLine: 1 },
        })),
        [{ tool: "propose_repository", input: { repository: "DEV/demo" } }],
        [
          {
            text: "Demo has one and reference has two.\nAF_SOURCES: DEV/demo//script.sh:1 DEV/reference//script.sh:1",
          },
        ],
      ];
    });
    const warn = vi.fn();
    onTestFinished(
      await startConversations(store, models, env, warn, repositories, undefined, discovery),
    );
    const prompt =
      "Compare script.sh in demo and reference, then change demo to match reference and run tests.";
    const { id } = await api.createConversation({ requestId: randomUUID(), prompt });
    const wait = () =>
      vi.waitFor(
        async () => {
          const chat = await api.getTask(id);
          expect(chat.status).toBe("completed");
          return chat;
        },
        { timeout: 10000 },
      );
    expect(await wait()).toMatchObject({
      repo: null,
      chat: { edit: false, execute: false, scopeVersion: 0 },
    });
    const events = await listAllEvents(api, id);
    expect(events.some((e) => e.type === "execution")).toBe(false);
    const answer = conversationEventSchema.parse(
      events.findLast((e) => e.type === "task.completed"),
    );
    if (answer.type !== "task.completed") throw Error("Missing comparison");
    const { workIn, continueRequest, turn, citations } = answer.payload;
    expect(citations?.map((c) => c.sha).sort()).toEqual([f.sha, other.head].sort());
    expect(continueRequest).toBe(prompt);
    expect(workIn).toMatchObject({
      provider: "git",
      slug: f.path,
      sha: f.sha,
      ref: { tla: "DEV", repo: "demo" },
    });
    const { provider, slug, sha, ref } = workIn!;
    const attached = await api.setChatRepositories(id, {
      version: 0,
      repositories: [ref!],
      expected: { provider, slug, sha, turn },
    });
    expect(attached).toMatchObject({ id, repo: "demo", chat: { edit: true, scopeVersion: 1 } });
    await api.sendMessage(id, {
      requestId: randomUUID(),
      scopeVersion: attached.chat!.scopeVersion,
      text: continueRequest!,
      turn: { intent: "edit" },
    });
    const worker = executionWorker(
      env,
      store,
      "worker",
      createSandboxProvider(env),
      async () => null,
      f.models,
    );
    onTestFinished(() => worker.close());
    const work = async (expectedId = id) => {
      const claim = await vi.waitFor(
        async () => {
          const next = await store.claimWork("worker", 30000, worker.limits);
          if (!next) throw Error("Waiting for workspace");
          return next;
        },
        { timeout: 10000 },
      );
      expect(claim.id).toBe(expectedId);
      expect((claim.execution ?? claim.publication)?.repo.id).toBe(repo.id);
      const signal = new AbortController().signal;
      if (claim.execution) await worker.run(claim.execution, signal);
      else await worker.publish(claim.publication!, signal);
    };
    await work();
    await work();
    expect((await wait()).turns).toBe(2);
    const edit = models.requests.find((request) =>
      request.tools.some((t) => t.name === "edit_files"),
    );
    expect(JSON.stringify(edit?.messages)).toContain("Demo has one and reference has two.");
    const { files, draft } = await api.taskChanges(id);
    expect(files).toMatchObject([{ path }]);
    expect(files[0]?.diff).toContain("+two");
    const revision = draft!.current!.id;
    expect(draft?.checks).toMatchObject([
      { current: true, revision, operation: { command }, result: { exitCode: 0 } },
    ]);
    const publish = {
      text: "Push the current changes to a new branch.",
      requestId: randomUUID(),
      scopeVersion: attached.chat!.scopeVersion,
      turn: { intent: "edit" as const, publicationRevision: revision },
    };
    await expect(
      api.sendMessage(id, {
        ...publish,
        turn: { ...publish.turn, publicationRevision: randomUUID() },
      }),
    ).rejects.toMatchObject({ status: 409 });
    await api.sendMessage(id, publish);
    await work();
    const ready = (await api.taskChanges(id)).draft!.publication!;
    const branch = ready.branch;
    expect(ready.phase, ready.issue).toBe("ready");
    expect(ready.message).toContain("Match reference script");
    const history = await listAllEvents(api, id);
    expect(
      history.filter((e) => e.type === "user.message" && e.payload.text === publish.text),
    ).toHaveLength(1);
    expect((await api.getTask(id)).turns).toBe(3);
    expect(remote("branch", "--list", branch)).toBe("");
    await api.publication(id, {
      action: "confirm",
      requestId: randomUUID(),
      id: ready.id,
      approval: ready.approval!,
    });
    await work();
    expect(remote("show", branch + ":" + path)).toBe("two\n");
    expect(remote("show", "main:" + path)).toBe("one\n");
    // An explicit single target can run the same private edit and check
    // without an attachment request, second user turn or publication.
    const direct = await api.createConversation({
      requestId: randomUUID(),
      prompt: "In demo please replace one with two in script.sh and run tests.",
      turn: { intent: "ask", autoSelect: true },
    });
    await work(direct.id);
    await work(direct.id);
    await vi.waitFor(
      async () =>
        expect(await api.getTask(direct.id)).toMatchObject({
          repo: "demo",
          turns: 1,
          status: "completed",
          chat: { scopeVersion: 1 },
        }),
      { timeout: 10000 },
    );
    const changes = await api.taskChanges(direct.id);
    expect(changes.files[0]?.diff).toContain("+two");
    expect(changes.draft?.checks).toMatchObject([{ result: { exitCode: 0 } }]);
    expect(changes.draft?.publication).toBeFalsy();
    expect(warn).not.toHaveBeenCalled();
  },
  120000,
);

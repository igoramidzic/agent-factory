import { randomUUID } from "node:crypto";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { createSecretRunnerAuth } from "@af/api/runner-auth";
import { buildApp } from "@af/api";
import { createClient } from "@af/client/browser";
import * as core from "@af/core";
import { loadEnv, managedWorkspaceRoute, type RepositorySnapshot } from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { appliedMigrations } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { startConversations } from "../../api/src/conversations";
import { conversationRepositories } from "../../api/src/repositories";
import { environmentImage } from "../src/environment-image";
import { executionWorker } from "../src/execution";
import { createSandboxProvider } from "../src/providers";
import { RemoteStore } from "../src/remote-store";
import { labelledByWorker } from "../src/sandboxes";
import { publicationFixture } from "./publication-fixture";

it("selects only configured images from the pinned root, including mixed and incomplete trees", async () => {
  const env = loadEnv({
    AF_SANDBOX_IMAGE: "fallback",
    AF_ENVIRONMENT_NODE_IMAGE: "node",
    AF_ENVIRONMENT_PYTHON_IMAGE: "python",
    AF_ENVIRONMENT_DOTNET_IMAGE: "dotnet",
    AF_ENVIRONMENT_UNIVERSAL_IMAGE: "all",
  });
  const paths: string[] = [];
  const tree = vi.fn(async () => ({
    truncated: false,
    entries: paths.map((path) => ({ path, id: "", mode: "100644" })),
  }));
  const open = async () => ({ tree }) as unknown as RepositorySnapshot;
  const fallback = loadEnv({ AF_SANDBOX_IMAGE: "fallback" });
  expect(await environmentImage(fallback, undefined, open)).toBe("fallback");
  expect(await environmentImage(env, "python", open)).toBe("python");
  expect(tree).not.toHaveBeenCalled();
  for (const [path, image] of [
    ["package.json", "node"],
    ["tests.csproj", "dotnet"],
    ["pyproject.toml", "python"],
    ["other", "all"],
  ] as const) {
    paths[0] = path;
    expect(await environmentImage(env, undefined, open)).toBe(image);
    expect(await environmentImage(env, "auto", open)).toBe(image);
  }
  paths.splice(0, 1, "package.json", "global.json");
  expect(await environmentImage(env, undefined, open)).toBe("all");
  expect(await environmentImage(env, "auto", open)).toBe("all");
  tree.mockResolvedValueOnce({
    truncated: true,
    entries: [{ path: "package.json", mode: "100644", id: "" }],
  });
  expect(await environmentImage(env, "auto", open)).toBe("all");
  expect(await environmentImage(loadEnv({ AF_SANDBOX_IMAGE: "default" }), "dotnet", open)).toBe(
    "default",
  );
});

it.each([true, false])(
  "uses the pinned toolchain for commands and publication without a saved environment (personal sign-in %s)",
  async (signin) => {
    const revision = { provider: "gitlab", ref: "main", sha: "a".repeat(40) } as const;
    const repo = { slug: "group/project" };
    const taskId = "task";
    const lease = "lease";
    const requesterId = "owner";
    const personal = vi.fn(async (): Promise<string | null> => "personal-test-token");
    const env = loadEnv({
      AF_PROFILE: "cloud",
      AF_GITLAB_ENABLED: "true",
      AF_GITLAB_SIGNIN: String(signin),
      GITLAB_TOKEN: "service-test-token",
      AF_SCM_GITLAB_URL: "https://gitlab.example.com",
      AF_CONVERSATION_EXECUTION: "true",
      AF_CONVERSATION_EDITS: "true",
      AF_CONVERSATION_PUBLICATION: "true",
      AF_ENVIRONMENT_PYTHON_IMAGE: "python",
    });
    const fetch = vi.fn(async (url: string) =>
      Response.json(
        url.includes("/tree?")
          ? [{ path: "pyproject.toml", id: "b".repeat(40), mode: "100644" }]
          : { id: revision.sha },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    vi.spyOn(core, "executeCommand").mockImplementation(async (deps) => {
      expect((await deps.authorize()).image).toBe("python");
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        truncated: false,
        warm: false,
        durationMs: 1,
        timing: {},
      };
    });
    vi.spyOn(core, "publishDraft").mockImplementation(async (deps, _, signal) => {
      expect(await deps.resolveImage!(signal)).toBe("python");
      await deps.authorize();
    });
    const worker = executionWorker(
      env,
      { executionUpdate: vi.fn(), publicationUpdate: vi.fn() } as unknown as core.RunnerStore,
      "worker",
      { id: "docker", create: vi.fn(), cleanup: vi.fn() },
      personal,
      new ScriptedModel(() => []),
    );
    onTestFinished(() => worker.close());
    const signal = new AbortController().signal;
    const publish = () =>
      worker.publish(
        {
          repo,
          lease,
          action: { taskId, actor: requesterId, base: revision, phase: "preparing" },
        } as core.PublicationClaim,
        signal,
      );
    await worker.run({ repo, taskId, requesterId, revision, lease } as core.ExecutionClaim, signal);
    await publish();
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const n of [2, 4]) {
      expect(fetch).toHaveBeenNthCalledWith(
        n,
        expect.stringContaining("/tree?ref=" + revision.sha),
        expect.objectContaining({
          headers: {
            Authorization: "Bearer " + (signin ? "personal-test-token" : "service-test-token"),
          },
        }),
      );
    }
    if (signin) {
      personal.mockResolvedValueOnce(null);
      await expect(publish()).rejects.toThrow(/access|credential/i);
      expect(fetch).toHaveBeenCalledTimes(4);
    } else expect(personal).not.toHaveBeenCalled();
  },
);

it.skipIf(!hasTestDatabase || !process.env.AF_TEST_SANDBOX_RUNTIME)(
  "prepares an environment across remote worker replacements, invalidates changes, then verifies and publishes to a disposable bare repo",
  async () => {
    const f = await publicationFixture();
    const { env, store, pool, models, owner, repo, remote } = f;
    onTestFinished(() => f.cleanup());
    env.AF_ENVIRONMENT_NODE_IMAGE = env.AF_SANDBOX_IMAGE;
    env.AF_SANDBOX_IMAGE = "localhost/unused-missing:never";
    // An offline snapshot must bypass even the policy file read on both
    // execution and publication, including after a remote worker restart.
    env.AF_PNPM_MIRROR_POLICY = "/nonexistent/" + randomUUID() + ".json";
    env.AF_PREPARED_CACHE_MAX = 2;
    onTestFinished(async () => {
      await createSandboxProvider({ ...env, AF_PREPARED_CACHE_MAX: 0 }).cleanup(0);
    });
    const token = generateToken();
    await store.createApiToken({ userId: owner.id, name: "env-test", tokenHash: hashToken(token) });
    const secret = randomUUID();
    const repositories = conversationRepositories(store, env);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      executionEnabled: true,
      editingEnabled: true,
      privateRepositories: repositories,
      storeDraft: store.taskDraft.bind(store),
      submitPublication: store.submitPublication.bind(store),
      publicationProviders: ["git"],
      runners: {
        auth: createSecretRunnerAuth(secret),
        executionLimits: { max: 2, perUser: 2, drafts: true, publication: true },
        migrations: () => appliedMigrations(pool),
        gitlabToken: async () => null,
      },
    });
    onTestFinished(() => app.close());
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const api = createClient({ baseUrl, token });
    const stop = await startConversations(store, models, env, vi.fn(), repositories);
    onTestFinished(stop);
    const ref = { tla: repo.tlaKey, repo: repo.name };
    let environment = await api.saveEnvironment({
      name: "My checks",
      profile: "node",
      dependencyAccess: "offline",
      repositories: [ref],
    });
    async function work(id: string) {
      const workerId = randomUUID();
      const rpc = new RemoteStore({ url: baseUrl, workerId, token: async () => secret });
      const runner = executionWorker(
        env,
        rpc,
        workerId,
        labelledByWorker(createSandboxProvider(env), workerId),
        async () => null,
        models,
      );
      try {
        await vi.waitFor(
          async () =>
            expect((await store.queueSnapshot(2)).queued.map((row) => row.id)).toContain(id),
          { timeout: 10000 },
        );
        const claim = await rpc.claimWork(workerId, 30000, runner.limits);
        expect(claim?.id).toBe(id);
        expect((claim?.publication ?? claim?.execution)?.workspaceRoute).toEqual(
          managedWorkspaceRoute,
        );
        expect((claim?.publication ?? claim?.execution)?.environment?.dependencyAccess).toBe(
          "offline",
        );
        const signal = new AbortController().signal;
        if (claim!.publication) await runner.publish(claim!.publication, signal);
        else await runner.run(claim!.execution!, signal);
      } finally {
        await runner.close();
      }
    }
    async function prepare(warm: boolean) {
      const chat = await api.createConversation({
        ...ref,
        requestId: randomUUID(),
        environment: { id: environment.id, version: environment.version },
        workspaceRoute: managedWorkspaceRoute,
        prompt: "Prepare this environment",
        prepareEnvironment: true,
      });
      await work(chat.id);
      const result = (await store.executionContext(chat.id, 1)).receipts[0]?.result;
      expect(result).toMatchObject({ warm, exitCode: 0 });
      await vi.waitFor(async () => expect((await api.getTask(chat.id)).status).toBe("completed"), {
        timeout: 10000,
      });
      return chat.id;
    }
    await prepare(false);
    await prepare(true);
    environment = await api.saveEnvironment({ ...environment, name: "Version two" });
    const id = await prepare(false);
    expect(models.requests).toHaveLength(0);
    const draft = await f.save(id);
    const branch = "af/environment";
    await api.publication(id, {
      action: "prepare",
      requestId: randomUUID(),
      revision: draft.id,
      branch,
      message: "Fixture",
    });
    await work(id);
    const ready = (await api.taskChanges(id)).draft!.publication!;
    expect(ready.phase, ready.issue).toBe("ready");
    expect(remote("branch", "--list", branch)).toBe("");
    await api.publication(id, {
      action: "confirm",
      requestId: randomUUID(),
      id: ready.id,
      approval: ready.approval!,
    });
    await work(id);
    expect((await api.taskChanges(id)).draft!.publication?.phase).toBe("published");
    expect(remote("rev-parse", branch).trim()).toBe(ready.commit);
  },
  120000,
);

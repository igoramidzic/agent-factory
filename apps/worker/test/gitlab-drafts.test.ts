import { randomUUID } from "node:crypto";
import { buildApp } from "@af/api";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { createSecretRunnerAuth } from "@af/api/runner-auth";
import { createClient } from "@af/client/browser";
import {
  loadEnv,
  type Publication,
  type ExecutionClaim,
  type PublicationTransport,
} from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { appliedMigrations } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { startConversations } from "../../api/src/conversations";
import { conversationRepositories } from "../../api/src/repositories";
import { executionWorker } from "../src/execution";
import * as providers from "../src/providers";
import { Worker } from "../src/worker";
import { RemoteStore } from "../src/remote-store";
import { publicationFixture } from "./publication-fixture";

const settings = {
  AF_GITLAB_DRAFTS_ONLY: "true",
  AF_GITLAB_SIGNIN: "true",
  AF_CONVERSATION_EDITS: "true",
  AF_CONVERSATION_PUBLICATION: "true",
  AF_SCM_GITLAB_URL: "https://gitlab.invalid",
  AF_SANDBOX_PROVIDER: "process",
  AF_WORKER_MODE: "once",
};

it("requires personal GitLab access without private command execution", () => {
  expect(loadEnv({}).AF_GITLAB_DRAFTS_ONLY).toBe(false);
  expect(loadEnv({ AF_PROFILE: "local" }).AF_GITLAB_DRAFTS_ONLY).toBe(false);
  for (const override of [
    { AF_CONVERSATION_EXECUTION: "true" },
    { AF_GITLAB_SIGNIN: "false" },
    { AF_CONVERSATION_EDITS: "false" },
    { AF_SCM_GITLAB_URL: "http://example.invalid" },
    { AF_SCM_GITLAB_MODE: "read-only" },
    { AF_SCM_GITLAB_GIT_URL_TEMPLATE: "ssh://example.invalid/{slug}" },
  ])
    expect(() => loadEnv({ ...settings, ...override })).toThrow(/GitLab/);
  expect(
    loadEnv({ ...settings, AF_CONVERSATION_PUBLICATION: "false", AF_SCM_GITLAB_MODE: "read-only" })
      .AF_CONVERSATION_EXECUTION,
  ).toBe(false);
});

it.skipIf(!hasTestDatabase)(
  "edits with GitLab reads on a process job and publishes a draft MR only after confirmation",
  async ({ onTestFinished }) => {
    const f = await publicationFixture("gitlab");
    onTestFinished(() => f.cleanup());
    const { store, pool, owner, sha } = f;
    const slug = "team/demo";
    let branch = "";
    await pool.query("UPDATE repos SET slug=$1,setup=jsonb_build_array('exit 1') WHERE id=$2", [
      slug,
      f.repo.id,
    ]);
    const env = loadEnv(settings);
    const credential = randomUUID();
    const localFetch = globalThis.fetch;
    const blob = "a".repeat(40);
    const reads: string[] = [];
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (typeof url !== "string" || !url.startsWith(env.AF_SCM_GITLAB_URL + "/"))
        return localFetch(url, init);
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + credential);
      const path = new URL(url).pathname.split("/repository/")[1];
      reads.push(path ?? "project");
      if (!path) return Response.json({ default_branch: "main" });
      if (path === "branches/" + encodeURIComponent(branch))
        return Response.json({ commit: { id: f.remote("rev-parse", branch).trim() } });
      if (path === "branches/main") return Response.json({ commit: { id: sha } });
      if (path === "commits/" + sha) return Response.json({ id: sha });
      if (path === "tree") return Response.json([{ path: "script.sh", mode: "100755", id: blob }]);
      if (path === "blobs/" + blob + "/raw") return new Response("one\n");
      throw Error("Unexpected GitLab request");
    });
    onTestFinished(() => {
      mock.mockRestore();
    });
    const repositories = conversationRepositories(store, env, async () => credential);
    const secret = randomUUID();
    const limits = { drafts: true, gitlabDraftsOnly: true, max: 1, perUser: 1, publication: true };
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      editingEnabled: true,
      gitlabDraftsOnly: true,
      executionEnabled: false,
      privateRepositories: repositories,
      storeDraft: store.taskDraft.bind(store),
      submitPublication: store.submitPublication.bind(store),
      publicationProviders: ["gitlab"],
      runners: {
        auth: createSecretRunnerAuth(secret),
        executionLimits: limits,
        migrations: () => appliedMigrations(pool),
        gitlabToken: async (id) => (id === owner.id ? credential : null),
      },
    });
    onTestFinished(() => app.close());
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    const token = generateToken();
    await store.createApiToken({ userId: owner.id, name: "test", tokenHash: hashToken(token) });
    const api = createClient({ baseUrl: url, token });
    const catalog = await api.catalog();
    expect(catalog).toMatchObject({ editingAvailable: true, publicationAvailable: true });
    expect(catalog.executionAvailable).toBeUndefined();
    const models = new ScriptedModel((_, __, r) =>
      r.tools.some((t) => t.name === "prepare_publication")
        ? [
            [
              {
                tool: "prepare_publication",
                input: {
                  message: "Update script",
                  title: "Update script",
                  body: "Tests did not run.",
                },
              },
            ],
            [{ text: "Preparing the draft MR for confirmation." }],
          ]
        : r.system.startsWith("Classify user intent")
          ? [[{ text: "EDIT" }], [{ text: "Updated script. Tests did not run." }]]
          : [
              [
                {
                  tool: "edit_files",
                  input: {
                    edits: [
                      { action: "replace", path: "script.sh", old_text: "one", new_text: "two" },
                    ],
                  },
                },
              ],
            ],
    );
    const warn = vi.fn();
    onTestFinished(await startConversations(store, models, env, warn, repositories));
    const { id, chat } = await api.createConversation({
      requestId: randomUUID(),
      tla: "DEV",
      repo: "demo",
      turn: { intent: "edit" },
      prompt: "Change one to two in script.sh.",
    });
    expect(chat).toMatchObject({ edit: true, execute: false, intent: "edit" });
    const boxes = { id: "process", create: vi.fn(), cleanup: vi.fn() };
    function job() {
      const remote = new RemoteStore({ url, workerId: randomUUID(), token: async () => secret });
      const personal = vi.fn(async (c: Pick<ExecutionClaim, "taskId" | "lease">) =>
        remote.executionToken(c.taskId, c.lease),
      );
      const worker = executionWorker(env, remote, "runner", boxes, personal, models);
      onTestFinished(() => worker.close());
      const claim = () =>
        vi.waitFor(
          async () => {
            const next = await remote.claimWork("", 30000, worker.limits);
            if (!next) throw Error("No job. " + JSON.stringify(warn.mock.calls));
            return next;
          },
          { timeout: 5000 },
        );
      return { worker, remote, personal, claim };
    }
    const editJob = job();
    await expect(
      editJob.remote.claimWork("", 30000, { ...limits, gitlabDraftsOnly: false }),
    ).rejects.toThrow();
    const c = (await editJob.claim()).execution!;
    expect(c.edit).toBeDefined();
    const signal = new AbortController().signal;
    await expect(
      editJob.worker.run({ ...c, edit: undefined, proposal: undefined }, signal),
    ).rejects.toThrow();
    expect(editJob.personal).not.toHaveBeenCalled();
    const before = reads.length;
    await editJob.worker.run(c, signal);
    expect(reads.slice(before)).toContain("blobs/" + blob + "/raw");
    await vi.waitFor(async () => expect((await api.getTask(id)).status).toBe("completed"), {
      timeout: 5000,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(models.requests.flatMap((r) => r.tools.map((t) => t.name))).not.toContain("run_command");
    expect(models.requests[0]!.system).not.toContain("later workflow");
    const { draft, files } = await api.taskChanges(id);
    expect(draft).toMatchObject({ publishable: true, checks: [] });
    expect(files[0]?.diff).toContain("+two");
    const git = providers.createScmRegistry(f.env).get("git");
    const transport = git.publication!(f.path);
    let mr: Awaited<ReturnType<NonNullable<PublicationTransport["requests"]>>>[number] | undefined;
    const create = vi.fn(async (a: Publication) => {
      mr = {
        url: "https://gitlab.invalid/team/demo/-/merge_requests/1",
        number: 1,
        authorLogin: "Fixture",
        title: a.request!.title,
        body: a.request!.body,
        draft: true,
        sameRepo: true,
        state: "open",
        headBranch: branch,
        baseBranch: "main",
        headSha: a.commit!,
      };
      return "sent" as const;
    });
    const registry = vi.spyOn(providers, "createScmRegistry").mockImplementation((_, options) => {
      expect(options?.gitlabToken).toBe(credential);
      return {
        get: () => ({
          ...git,
          id: "gitlab",
          opensPullRequests: true,
          publication: () => ({ ...transport, requests: async () => (mr ? [mr] : []), create }),
        }),
      };
    });
    onTestFinished(() => {
      registry.mockRestore();
    });
    await api.sendMessage(id, {
      requestId: randomUUID(),
      text: "Open a draft merge request.",
      turn: { intent: "edit", publicationRevision: draft!.current!.id },
    });
    const preview = job();
    const pub = (await preview.claim()).publication!;
    branch = pub.action.branch;
    expect(branch).toMatch(/^agent-factory\//);
    await expect(
      preview.worker.publish({ ...pub, repo: { ...pub.repo, scmProvider: "git" } }, signal),
    ).rejects.toThrow();
    await preview.worker.publish(pub, signal);
    const ready = (await api.taskChanges(id)).draft!.publication!;
    expect(ready).toMatchObject({
      phase: "ready",
      evidence: { checks: [], chatChecks: [], review: "skipped" },
    });
    expect(await transport.head(branch)).toBeNull();
    expect(create).not.toHaveBeenCalled();
    await api.publication(id, {
      action: "confirm",
      id: ready.id,
      requestId: randomUUID(),
      approval: ready.approval!,
    });
    const send = job();
    const onIdle = vi.fn();
    const legacy = vi.fn();
    const claims = vi.spyOn(send.remote, "claimWork");
    const jobWorker = new Worker({
      workerId: "runner",
      concurrency: 1,
      store: send.remote,
      execution: send.worker,
      run: legacy,
      leaseMs: 30000,
      maxAttempts: 2,
      onIdle,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    try {
      await jobWorker.start();
      await vi.waitFor(() => expect(onIdle).toHaveBeenCalledOnce(), { timeout: 5000 });
    } finally {
      await jobWorker.stop();
    }
    expect(legacy).not.toHaveBeenCalled();
    expect(claims).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(mr?.title).toBe("Draft: Update script");
    expect(f.remote("show", branch + ":script.sh")).toBe("two\n");
    expect(f.remote("rev-parse", "main").trim()).toBe(sha);
    expect((await api.taskChanges(id)).draft!.publication).toMatchObject({
      phase: "published",
      link: { number: 1 },
    });
    expect(boxes.create).not.toHaveBeenCalled();
  },
  20000,
);

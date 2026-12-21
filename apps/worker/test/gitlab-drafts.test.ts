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
import { createGitLabDirectory } from "@af/scm-gitlab";
import { createGitLabConnect } from "../../api/src/gitlab";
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

const dev = {
  ...settings,
  AF_DEPLOYMENT_ENV: "dev",
  AF_DEV_PROCESS_COMMAND_REPOS: "team/demo",
  AF_CONVERSATION_EXECUTION: "true",
  AF_GITLAB_DRAFTS_ONLY: "false",
  AF_STORE_URL: "https://service.invalid/boxes",
  CLOUD_RUN_JOB: "dev-job",
  CLOUD_RUN_EXECUTION: "dev-job-abc",
};

it("limits process commands to explicitly approved dev jobs and projects", () => {
  expect(loadEnv({}).AF_DEV_PROCESS_COMMAND_REPOS).toBeUndefined();
  expect(loadEnv(dev).AF_DEV_PROCESS_COMMAND_REPOS).toEqual(["team/demo"]);
  const readable = { ...dev, AF_DEV_PROCESS_COMMAND_REPOS: "gitlab:readable" };
  expect(loadEnv(readable).AF_DEV_PROCESS_COMMAND_REPOS).toBe("gitlab:readable");
  const service = {
    ...dev,
    AF_WORKER_MODE: "dispatch",
    AF_RUNNER_API: "true",
    AF_RUNNER_CLOUD_RUN_JOB: "projects/example/locations/region/jobs/dev-job",
  };
  expect(loadEnv(service).AF_CONVERSATION_EXECUTION).toBe(true);
  expect(() => loadEnv({ ...service, AF_RUNNER_API: "false" })).toThrow();
  for (const override of [
    { AF_DEPLOYMENT_ENV: "" },
    { AF_DEPLOYMENT_ENV: "prod" },
    { AF_PROFILE: "local" },
    { AF_DEV_PROCESS_COMMAND_REPOS: "team/*" },
    { AF_DEV_PROCESS_COMMAND_REPOS: "gitlab:readable,team/demo" },
    { AF_WORKER_MODE: "run" },
    { CLOUD_RUN_EXECUTION: "" },
    { CLOUD_RUN_JOB: "" },
    { AF_RUNNER: "process" },
    { AF_STORE_URL: "" },
    { AF_STORE_URL: "http://service.invalid" },
    { DATABASE_URL: "postgres://example.invalid" },
    { AF_RUNNER_TOKEN: "x".repeat(32) },
    { AF_GITLAB_DRAFTS_ONLY: "true" },
    { AF_CONVERSATION_EXECUTION: "false" },
    { AF_GITLAB_SIGNIN: "false" },
    { AF_SIGNUP: "open" },
    { AF_SECRET_KEY: "x".repeat(32) },
    { AF_SANDBOX_ENV: "EXAMPLE" },
    { AF_GITLAB_ENABLED: "false" },
    { AF_SCM_GITLAB_URL: "http://example.invalid" },
    { GITLAB_TOKEN: "example" },
    { AF_SCM_GITLAB_GIT_URL_TEMPLATE: "ssh://example.invalid/{slug}" },
  ])
    for (const profile of [dev, readable])
      expect(() => loadEnv({ ...profile, ...override })).toThrow();
});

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

it.skipIf(!hasTestDatabase).for(["draft", "listed", "read-only", "revoked"])(
  "enforces GitLab shell, edit and publication permissions through a process job (%s)",
  { timeout: 20000 },
  async (mode, { onTestFinished }) => {
    const readable = mode === "read-only" || mode === "revoked";
    const commands = mode !== "draft";
    let revoked = false;
    const f = await publicationFixture("gitlab");
    onTestFinished(() => f.cleanup());
    const { store, pool, owner, sha } = f;
    const slug = "team/demo";
    let branch = "";
    await pool.query("UPDATE repos SET slug=$1,setup=jsonb_build_array('exit 1') WHERE id=$2", [
      slug,
      f.repo.id,
    ]);
    const env = loadEnv(
      readable
        ? { ...dev, AF_DEV_PROCESS_COMMAND_REPOS: "gitlab:readable" }
        : commands
          ? dev
          : settings,
    );
    const devProcessRepos = env.AF_DEV_PROCESS_COMMAND_REPOS;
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
      if (revoked) return new Response(null, { status: 403 });
      if (!path)
        return Response.json({
          default_branch: "main",
          path_with_namespace: "outside/library",
          web_url: "https://gitlab.invalid/outside/library",
          permissions: { project_access: { access_level: 20 } },
        });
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
    const limits = {
      drafts: true,
      gitlabDraftsOnly: !commands,
      devProcessRepos,
      max: 1,
      perUser: 1,
      publication: true,
    };
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      gitlab: createGitLabConnect({
        store,
        catalogPath: null,
        devReadableGitLab: readable,
        url: env.AF_SCM_GITLAB_URL,
        directory: async (user) =>
          user === owner.id
            ? createGitLabDirectory({ url: env.AF_SCM_GITLAB_URL, token: credential })
            : null,
      }),
      editingEnabled: true,
      gitlabDraftsOnly: !commands,
      devProcessRepos,
      executionEnabled: commands,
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
    expect(catalog.executionAvailable).toBe(commands || undefined);
    expect(catalog.devProcessCommands).toBe(commands || undefined);
    expect(catalog.devReadableGitLab).toBe(readable || undefined);
    let checking = readable;
    const models = new ScriptedModel((_, __, r) =>
      checking
        ? [
            [
              {
                tool: "run_command",
                input: {
                  command: readable
                    ? "cat script.sh && echo transient > script.sh"
                    : 'test -z "$GITLAB_TOKEN" && test -f ready && cat script.sh && echo transient > script.sh',
                  cwd: ".",
                  timeoutSeconds: 10,
                },
              },
            ],
            [{ text: "Checked the draft." }],
          ]
        : r.tools.some((t) => t.name === "prepare_publication")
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
              [{ text: "Preparing the MR." }],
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
      ...(readable ? { repo: "gitlab:outside/library" } : { tla: "DEV", repo: "demo" }),
      turn: { intent: "edit" },
      prompt: readable ? "Run a shell check on script.sh." : "Change one to two in script.sh.",
    });
    expect(chat).toMatchObject({ edit: !readable, execute: commands, intent: "edit" });
    expect(chat?.devProcessCommands).toBe(commands || undefined);
    const boxes = providers.createSandboxProvider(env);
    const provision = vi.spyOn(boxes, "create");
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
    const signal = new AbortController().signal;
    const git = providers.createScmRegistry(f.env).get("git");
    if (readable) {
      const shell = job();
      await expect(
        shell.remote.claimWork("", 30000, { ...limits, devProcessRepos: [slug] }),
      ).rejects.toThrow();
      const command = (await shell.claim()).execution!;
      expect(command.repo).toMatchObject({ slug: "outside/library", readOnly: true });
      expect(command.devProcessCommand).toBe(true);
      const names = models.requests.flatMap((r) => r.tools.map((t) => t.name));
      expect(names).toContain("run_command");
      expect(names).not.toContain("edit_files");
      expect(names).not.toContain("offer_publication");
      const clone = vi.fn(() => git.getCloneAccess(f.path));
      const registry = vi.spyOn(providers, "createScmRegistry").mockImplementation((_, options) => {
        expect(options?.gitlabToken).toBe(credential);
        return { get: () => ({ ...git, id: "gitlab", getCloneAccess: clone }) };
      });
      onTestFinished(() => {
        registry.mockRestore();
      });
      revoked = mode === "revoked";
      const before = reads.length;
      await shell.worker.run(command, signal);
      expect(reads.slice(before)).toContain("commits/" + sha);
      const { receipts } = await store.executionContext(id, 1);
      expect(receipts.at(-1)?.result).toMatchObject(
        revoked ? { failure: "access", stdout: "" } : { exitCode: 0, stdout: "one\n" },
      );
      expect(clone).toHaveBeenCalledTimes(revoked ? 0 : 1);
      expect(provision).toHaveBeenCalledTimes(revoked ? 0 : 1);
      expect(f.remote("show", "main:script.sh")).toBe("one\n");
      return;
    }
    const editJob = job();
    await expect(
      editJob.remote.claimWork("", 30000, {
        ...limits,
        gitlabDraftsOnly: false,
        devProcessRepos: undefined,
      }),
    ).rejects.toThrow();
    const c = (await editJob.claim()).execution!;
    expect(c.edit).toBeDefined();
    await expect(
      editJob.worker.run(
        { ...c, edit: undefined, proposal: undefined, repo: { ...c.repo, slug: "other/project" } },
        signal,
      ),
    ).rejects.toThrow();
    expect(editJob.personal).not.toHaveBeenCalled();
    const before = reads.length;
    await editJob.worker.run(c, signal);
    expect(reads.slice(before)).toContain("blobs/" + blob + "/raw");
    await vi.waitFor(async () => expect((await api.getTask(id)).status).toBe("completed"), {
      timeout: 5000,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(models.requests.some((r) => r.tools.some((t) => t.name === "run_command"))).toBe(
      commands,
    );
    expect(models.requests[0]!.system).not.toContain("later workflow");
    const { draft, files } = await api.taskChanges(id);
    expect(draft).toMatchObject({ publishable: true, checks: [] });
    expect(files[0]?.diff).toContain("+two");
    const transport = git.publication!(f.path);
    let mr: Awaited<ReturnType<NonNullable<PublicationTransport["requests"]>>>[number] | undefined;
    const create = vi.fn(async (a: Publication) => {
      mr = {
        url: "https://gitlab.invalid/team/demo/-/merge_requests/1",
        number: 1,
        authorLogin: "Fixture",
        title: a.request!.title,
        body: a.request!.body,
        draft: false,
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
          getCloneAccess: () => git.getCloneAccess(f.path),
          opensPullRequests: true,
          publication: () => ({ ...transport, requests: async () => (mr ? [mr] : []), create }),
        }),
      };
    });
    onTestFinished(() => {
      registry.mockRestore();
    });
    expect(provision).not.toHaveBeenCalled();
    if (commands) {
      await pool.query("UPDATE repos SET setup=jsonb_build_array('touch ready') WHERE id=$1", [
        f.repo.id,
      ]);
      checking = true;
      await api.sendMessage(id, {
        requestId: randomUUID(),
        text: "Run the requested shell check on the draft.",
        turn: { intent: "edit" },
      });
      const shell = job();
      const command = (await shell.claim()).execution!;
      expect(command.operation.command).toContain("cat script.sh");
      expect(command.devProcessCommand).toBe(true);
      expect(
        models.requests.some((request) => request.system.includes("sharing the worker identity")),
      ).toBe(true);
      await expect(
        shell.worker.run({ ...command, repo: { ...command.repo, slug: "team/other" } }, signal),
      ).rejects.toThrow();
      await expect(
        shell.worker.run({ ...command, devProcessCommand: undefined }, signal),
      ).rejects.toThrow();
      await expect(
        shell.worker.run({ ...command, repo: { ...command.repo, readOnly: true } }, signal),
      ).rejects.toThrow();
      expect(shell.personal).not.toHaveBeenCalled();
      await shell.worker.run(command, signal);
      await vi.waitFor(async () => expect((await api.getTask(id)).status).toBe("completed"), {
        timeout: 5000,
      });
      const { receipts } = await store.executionContext(id, 2);
      expect(receipts.at(-1)?.result).toMatchObject({ exitCode: 0, stdout: "two\n", warm: false });
      expect((await api.taskChanges(id)).files[0]?.diff).toContain("+two");
      checking = false;
    }
    await api.sendMessage(id, {
      requestId: randomUUID(),
      text: "Open a merge request.",
      turn: { intent: "edit", createRequest: true, publicationRevision: draft!.current!.id },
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
      phase: "queued",
      evidence: {
        checks: [],
        chatChecks: commands ? [expect.objectContaining({ exitCode: 0 })] : [],
        review: "skipped",
      },
    });
    expect(await transport.head(branch)).toBeNull();
    expect(create).not.toHaveBeenCalled();
    // Verification queues a separate write job without another user action.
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
    expect(mr?.title).toBe("Update script");
    expect(f.remote("show", branch + ":script.sh")).toBe("two\n");
    expect(f.remote("rev-parse", "main").trim()).toBe(sha);
    expect((await api.taskChanges(id)).draft!.publication).toMatchObject({
      phase: "published",
      link: { number: 1 },
    });
    expect(provision).toHaveBeenCalledTimes(commands ? 1 : 0);
  },
);

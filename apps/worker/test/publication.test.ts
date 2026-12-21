import { randomUUID } from "node:crypto";
import { buildApp } from "@af/api";
import { createTokenAuth, generateToken, hashToken } from "@af/api/auth";
import { createSecretRunnerAuth } from "@af/api/runner-auth";
import { createClient } from "@af/client/browser";
import {
  type Publication,
  type PublicationAction,
  type PublicationEvidence,
  type PublicationClaim,
  hostCiPolicy,
  publishDraft,
} from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { migrate, appliedMigrations } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { openGitRepository } from "@af/scm-git";
import { describe, it, expect, afterEach } from "vitest";
import { executionWorker } from "../src/execution";
import { createSandboxProvider, createScmRegistry, pipelineConfig } from "../src/providers";
import { RemoteStore } from "../src/remote-store";
import { serviceFiles } from "./service-fixture";
import { publicationFixture } from "./publication-fixture";
import { hasMirrorImages, mirrorFixture } from "./pnpm-mirror-fixture";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const limits = { max: 2, perUser: 2, drafts: true, publication: true };
const branch = "agent-factory/sample";
const prepare = (revision: string) => ({
  action: "prepare" as const,
  requestId: randomUUID(),
  revision,
  branch,
  message: "Update script",
});
const confirm = (a: Publication) => ({
  action: "confirm" as const,
  requestId: randomUUID(),
  id: a.id,
  approval: a.approval!,
});
const evidence: PublicationEvidence = {
  account: "example",
  identity: "Test",
  repository: "example/repo",
  tree: "b".repeat(40),
  commit: "c".repeat(40),
  diff: "diff",
  policy: "test",
  checks: [{ command: "test", base: "passed", outcome: "passed" }],
  reviewer: "mock",
  review: "passed",
  findings: [],
  timing: { prepare: 1, verify: 2, review: 3 },
};
async function setup(
  provider: "git" | "github" | "gitlab" = "git",
  offline = false,
  files: Record<string, string> = {},
) {
  const f = await publicationFixture(provider, offline, files);
  cleanup.push(() => f.cleanup());
  const { store, owner, pool } = f;
  const { id, draft } = await f.chat();
  const token = "runner-publication-token-fixture";
  const providers: string[] = [provider];
  const app = await buildApp({
    store,
    auth: createTokenAuth(store),
    editingEnabled: true,
    executionEnabled: true,
    publicationProviders: providers,
    submitPublication: store.submitPublication.bind(store),
    storeDraft: store.taskDraft.bind(store),
    privateRepositories: (task, signal) => ({
      async authorize() {
        if (!(await store.getAccessibleRepo(task.requesterId, f.repo.id))) throw Error("Denied");
      },
      async resolve(ref) {
        return (await openGitRepository(f.path, ref, signal)).revision;
      },
      open: () => openGitRepository(f.path, f.sha, signal),
    }),
    runners: {
      auth: createSecretRunnerAuth(token),
      executionLimits: limits,
      migrations: () => appliedMigrations(pool),
      gitlabToken: async () => "scoped-credential",
    },
  });
  cleanup.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  async function client(name: string) {
    const token = generateToken();
    const user = (await store.findUserByEmail(name + "@example.com"))!;
    await store.createApiToken({ userId: user.id, name, tokenHash: hashToken(token) });
    return createClient({ token, baseUrl });
  }
  const api = await client("one");
  const other = await client("two");
  const runner = new RemoteStore({ workerId: "runner", url: baseUrl, token: async () => token });
  const claim = async () => (await runner.claimWork("", 30000, limits))!.publication!;
  const update = (
    c: PublicationClaim,
    phase: "pushing" | "creating" | "pushed" | "heartbeat" | "rejected",
  ) => runner.publicationUpdate(c.action.taskId, "", c.lease, { phase });
  const view = async (target = id) => (await api.taskChanges(target)).draft!.publication!;
  const submit = (input: PublicationAction) => api.publication(id, input);
  const ready = async (target = id, revision = draft.id) => {
    await api.publication(target, {
      ...prepare(revision),
      ...(provider !== "git" && { request: { title: "Update", body: "Public body" } }),
    });
    const c = await claim();
    expect(
      await runner.publicationUpdate(target, "", c.lease, { phase: "verified", evidence }),
    ).toBe(true);
    return view(target);
  };
  return {
    ...f,
    id,
    draft,
    api,
    other,
    runner,
    claim,
    update,
    view,
    submit,
    ready,
    owner,
    providers,
  };
}
describe.skipIf(!hasTestDatabase)("private publication", () => {
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "checks base and candidate against separate services and binds confirmation to service policy",
    async () => {
      const { runner, claim, env, models, remote, draft, submit, view, pool } = await setup(
        "git",
        false,
        serviceFiles,
      );
      await pool.query("UPDATE repos SET verify=$1", [
        JSON.stringify(["node --test services.test.cjs"]),
      ]);
      const boxes = createSandboxProvider(env);
      async function run() {
        const worker = executionWorker(env, runner, "runner", boxes, async () => null, models);
        cleanup.push(() => worker.close());
        await worker.publish(await claim(), new AbortController().signal);
        expect(await boxes.list!()).toHaveLength(0);
        return view();
      }
      await submit(prepare(draft.id));
      const a = await run();
      expect(a.phase, a.issue).toBe("ready");
      expect(a.evidence?.checks).toMatchObject([{ base: "passed", outcome: "passed" }]);
      expect(JSON.stringify(a)).not.toContain("postgres://");
      await submit(confirm(a));
      env.AF_AUTOMATIC_SERVICES = false;
      expect((await run()).issue).toContain("policy");
      expect(remote("branch", "--list", branch)).toBe("");
    },
    120000,
  );
  it.skipIf(!hasMirrorImages)(
    "pins mirror policy across remote verification and confirmation",
    async () => {
      const { repo, runner, claim, env, models, remote, draft, submit, view } = await setup(
        "git",
        true,
      );
      const mirror = await mirrorFixture(repo.id);
      cleanup.push(() => mirror.cleanup());
      env.AF_PNPM_MIRROR_POLICY = mirror.file;
      env.AF_SANDBOX_IMAGE = process.env.AF_TEST_PNPM_IMAGE + ":no-store";
      const worker = executionWorker(
        env,
        runner,
        "runner",
        createSandboxProvider(env),
        async () => null,
        models,
      );
      cleanup.push(() => worker.close());
      const run = async () => worker.publish(await claim(), new AbortController().signal);
      await submit(prepare(draft.id));
      await run();
      const prepared = await view();
      expect(prepared.phase, prepared.issue).toBe("ready");
      expect(mirror.request).toHaveBeenCalledTimes(2);
      expect(JSON.stringify([prepared, models.requests])).not.toContain("mirror.example.org");
      await submit(confirm(prepared));
      await mirror.write([]);
      await run();
      expect((await view()).issue).toContain("policy");
      expect(remote("branch", "--list", branch)).toBe("");
      await submit(prepare(draft.id));
      await run();
      expect((await view()).issue).toContain("Base checks did not run");
      expect(mirror.request).toHaveBeenCalledTimes(2);
      expect(remote("branch", "--list", branch)).toBe("");
    },
    90000,
  );
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "blocks failed base and candidate setup separately before review or any external write",
    async () => {
      const { runner, claim, env, models, remote, draft, submit, view, pool } = await setup();
      const boxes = createSandboxProvider(env);
      const worker = executionWorker(env, runner, "runner", boxes, async () => null, models);
      cleanup.push(() => worker.close());
      for (const target of ["Base", "Candidate"]) {
        const setupStep =
          (target === "Base" ? "test ! -e old" : "test -e old") +
          " || { echo password=secret-marker; exit 1; }";
        await pool.query("UPDATE repos SET setup=$1", [JSON.stringify([setupStep])]);
        await submit(prepare(draft.id));
        await worker.publish(await claim(), new AbortController().signal);
        const failed = await view();
        expect(failed.phase).toBe("blocked");
        expect(failed.issue).toContain(target + " checks did not run");
        expect(JSON.stringify(failed)).not.toContain("secret-marker");
        expect(failed.approval).toBeUndefined();
        await expect(submit({ ...confirm(failed), approval: randomUUID() })).rejects.toMatchObject({
          status: 409,
        });
        expect(remote("branch", "--list", branch)).toBe("");
        expect(models.requests).toHaveLength(0);
        expect(await boxes.list!()).toHaveLength(0);
      }
    },
    90000,
  );
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "verifies in isolated boxes and publishes only the reviewed bytes, then advances the same chat",
    async () => {
      const { runner, claim, env, models, remote, id, api, draft, view, submit, sha, save } =
        await setup(
          "git",
          Boolean(process.env.AF_TEST_PNPM_FIXTURE && process.env.AF_TEST_PNPM_IMAGE),
        );
      const boxes = createSandboxProvider(env);
      const work = async () => {
        const c = await claim();
        const worker = executionWorker(env, runner, "runner", boxes, async () => null, models);
        await worker.publish(c, new AbortController().signal);
        await worker.close();
      };
      await submit(prepare(draft.id));
      await work();
      const a = await view();
      expect(a.phase, a.issue).toBe("ready");
      expect(a.evidence!.diff).toContain("deleted file mode");
      expect(remote("branch", "--list", branch)).toBe("");
      expect(JSON.stringify(models.requests)).not.toContain("Private rationale");
      await Promise.all([submit(confirm(a)), submit(confirm(a))]);
      await work();
      const result = await view();
      expect(result.phase, result.issue).toBe("published");
      expect(remote("rev-parse", branch).trim()).toBe(a.commit);
      expect(remote("rev-parse", branch + "^").trim()).toBe(sha);
      expect(remote("rev-parse", branch + "^{tree}").trim()).toBe(a.evidence!.tree);
      expect(remote("show", branch + ":note")).toBe("hello\r\n");
      expect(remote("ls-tree", branch, "script.sh")).toMatch(/^100755/);
      expect(remote("ls-tree", branch, "old")).toBe("");
      expect(remote("log", "-1", "--format=%B", branch).trim()).toBe(a.message);
      const changes = await api.taskChanges(id);
      expect(changes.files).toHaveLength(0);
      expect(changes.baseSha).toBe(a.commit);
      expect(changes.draft?.history.at(-1)?.historical).toBe(true);
      await expect(
        api.draftAction(id, {
          action: "restore",
          requestId: randomUUID(),
          expectedRevision: changes.draft!.current!.id,
          expectedPartial: null,
          target: draft.id,
        }),
      ).rejects.toMatchObject({ status: 409 });
      const next = await save(id, true);
      expect((await api.taskChanges(id)).files.map((f) => f.path)).toEqual(["note"]);
      await submit(prepare(next.id));
      await work();
      const second = await view();
      expect(second.phase, second.issue).toBe("ready");
      expect(second.target).toBe("main");
      expect(second.sourceHead).toBe(a.commit);
      await expect(submit(confirm(a))).rejects.toMatchObject({ status: 409 });
      await submit(confirm(second));
      await work();
      expect(remote("rev-parse", branch + "^").trim()).toBe(a.commit);
      expect(remote("show", branch + ":note")).toBe("next");
      expect(models.requests.length).toBe(2);
    },
    150000,
  );
});

describe.skipIf(!hasTestDatabase)("publication fencing", () => {
  it("never accepts host CI in place of branch-only git verification", async () => {
    const { id, runner, draft, submit, claim, view } = await setup("git");
    await submit(prepare(draft.id));
    const { lease } = await claim();
    await runner.publicationUpdate(id, "", lease, {
      phase: "verified",
      evidence: {
        ...evidence,
        policy: hostCiPolicy,
        checks: [],
        review: "skipped",
        chatChecks: [],
      },
    });
    const blocked = await view();
    expect(blocked.phase).toBe("blocked");
    expect(blocked.approval).toBeUndefined();
  });
  it("can stop the queued prompt and try again with the same saved draft", async () => {
    const { id, api, draft } = await setup("git");
    const prompt = {
      text: "Push the current changes to a new branch.",
      turn: { intent: "edit" as const, publicationRevision: draft.id },
    };
    await api.sendMessage(id, { ...prompt, requestId: randomUUID() });
    await api.cancel(id);
    expect((await api.getTask(id)).status).toBe("cancelled");
    expect((await api.taskChanges(id)).draft?.publication).toBeUndefined();
    const retry = await api.sendMessage(id, { ...prompt, requestId: randomUUID() });
    expect(retry.status).toBe("queued");
  });
  it("uses the normal message and cancel endpoints across the tool handoff", async () => {
    const { id, api, store, providers, draft, claim, update, view } = await setup("gitlab");
    const prompt = {
      requestId: randomUUID(),
      text: "Create a draft merge request for the current changes.",
      turn: { intent: "edit" as const, publicationRevision: draft.id },
    };
    providers.length = 0;
    await expect(api.sendMessage(id, prompt)).rejects.toMatchObject({ status: 409 });
    providers.push("gitlab");
    await expect(api.sendMessage(id, { ...prompt, queue: true })).rejects.toMatchObject({
      status: 409,
    });
    const sent = await api.sendMessage(id, prompt);
    expect(sent.status).toBe("queued");
    const actor = "conversation:" + randomUUID();
    await store.claimConversation(actor, 30000, 1);
    const messages = await store.listMessages(id, 0);
    expect(messages.map((m) => m.text)).toEqual([prompt.text]);
    await store.writeConversation(id, actor, {
      kind: "complete",
      through: messages[0]!.seq,
      messages: [],
      text: "Starting checks.",
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      publicationOffer: {
        revision: draft.id,
        digest: draft.digest,
        message: "Update script",
        request: { title: "Update script", body: "Match the example." },
      },
    });
    expect((await view()).request?.title).toBe("Update script");
    await api.sendMessage(id, prompt);
    expect(await store.listMessages(id, 0)).toHaveLength(1);
    const job = await claim();
    await api.cancel(id);
    expect(await update(job, "heartbeat")).toBe(false);
    expect(await view()).toMatchObject({ phase: "stopped", pushed: false });
    expect((await api.taskChanges(id)).draft!.current!.id).toBe(draft.id);
    expect((await api.getTask(id)).status).toBe("completed");
  });
  it("upgrades a saved chat, scopes access, rejects changed inputs, revoked access, and stale drafts", async () => {
    const {
      store,
      pool,
      owner,
      api,
      other,
      id,
      submit,
      ready,
      view,
      draft,
      providers,
      remote,
      claim,
      runner,
    } = await setup();
    await pool.query(
      "ALTER TABLE tasks DROP COLUMN publication_id; DROP TABLE publication_actions,private_publications; DELETE FROM schema_migrations WHERE version='0025_private_publications'",
    );
    expect(await migrate(pool)).toEqual(["0025_private_publications"]);
    expect((await api.catalog()).publicationAvailable).toBe(true);
    const input = prepare(draft.id);
    await expect(other.publication(id, input)).rejects.toMatchObject({ status: 404 });
    await expect(other.taskChanges(id)).rejects.toMatchObject({ status: 404 });
    await expect(other.listEvents(id)).rejects.toMatchObject({ status: 404 });
    providers.length = 0;
    await expect(submit(input)).rejects.toMatchObject({ status: 409 });
    providers.push("git");
    await expect(submit({ ...input, message: "password=VeryPrivateValue" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(submit({ ...input, message: "Update script (@reviewer)" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(submit({ ...input, branch: "main" })).rejects.toMatchObject({ status: 409 });
    await expect(
      submit({ ...input, request: { title: "Private", body: "No" } }),
    ).rejects.toMatchObject({ status: 409 });
    await submit(input);
    await submit(input);
    await expect(submit({ ...input, message: "new" })).rejects.toMatchObject({ status: 409 });
    expect(await store.claimConversation("wrong", 30000, 1)).toBeNull();
    expect(await store.claimWork("old", 30000, { max: 1, perUser: 1 })).toBeNull();
    const c = await claim();
    const progress = { step: "check", target: "base", index: 1, total: 3 } as const;
    expect(await runner.publicationUpdate(id, "", c.lease, { phase: "heartbeat", progress })).toBe(
      true,
    );
    expect((await api.listEvents(id)).events.at(-1)?.payload).toMatchObject({
      phase: "preparing",
      progress,
    });
    expect((await view()).phase).toBe("preparing");
    await runner.publicationUpdate(id, "", c.lease, {
      phase: "verified",
      evidence: { ...evidence, review: "blocked", findings: ["major"] },
    });
    expect((await view()).phase).toBe("blocked");
    const a = await ready();
    await expect(submit({ ...confirm(a), approval: randomUUID() })).rejects.toMatchObject({
      status: 409,
    });
    await pool.query("UPDATE repos SET read_only=true");
    await expect(submit(confirm(a))).rejects.toMatchObject({ status: 409 });
    await pool.query("UPDATE repos SET read_only=false,active=false");
    await expect(submit(confirm(a))).rejects.toMatchObject({ status: 403 });
    await pool.query("UPDATE repos SET active=true");
    await api.draftAction(id, {
      requestId: randomUUID(),
      expectedRevision: draft.id,
      expectedPartial: null,
      action: "restore",
      target: draft.id,
    });
    await expect(submit(confirm(a))).rejects.toMatchObject({ status: 409 });
    const current = (await api.taskChanges(id)).draft!.current!;
    expect(current.digest).toBe(draft.digest);
    await store.postMessage(id, "publish this");
    await expect(store.submitPublication(id, owner.id, prepare(current.id))).rejects.toThrow(
      /turn/,
    );
    expect(remote("branch", "--list", branch)).toBe("");
  });
  it("serializes across chats, rejects late receipts and preserves the reservation after lease loss", async () => {
    const { id, api, store, pool, view, ready, submit, claim, chat, update, draft, owner } =
      await setup("gitlab");
    const first = await ready();
    const second = await chat();
    const rival = await ready(second.id, second.draft.id);
    const key = confirm(first);
    await Promise.all([submit(key), submit(key), submit(confirm(first))]);
    await expect(api.publication(second.id, confirm(rival))).rejects.toMatchObject({ status: 409 });
    await expect(store.deleteTask(id)).rejects.toThrow(/publication/);
    await expect(store.postMessage(id, "another")).rejects.toThrow(/publication/);
    const c = await claim();
    expect(await store.executionRequester(id, "runner", c.lease)).toBe(owner.id);
    expect(await store.executionRequester(id, "runner", randomUUID())).toBeNull();
    expect(await store.publicationUpdate(id, "other", c.lease, { phase: "pushing" })).toBe(false);
    expect(await update(c, "pushing")).toBe(true);
    await pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [
      id,
    ]);
    expect(await update(c, "pushed")).toBe(false);
    await store.recoverExpired(2);
    expect((await view()).phase).toBe("uncertain");
    expect(await update(c, "heartbeat")).toBe(false);
    await expect(
      store.taskDraft(id, owner.id, null, {
        action: "discard",
        requestId: randomUUID(),
        expectedRevision: draft.id,
        expectedPartial: null,
      }),
    ).rejects.toThrow(/publication/);
    await expect(api.publication(second.id, confirm(rival))).rejects.toMatchObject({ status: 409 });
    await submit({ action: "reconcile", id: first.id, requestId: randomUUID() });
    const fresh = (await store.claimWork("runner", 30000, {
      ...limits,
      publication: false,
      publicationRecovery: true,
    }))!.publication!;
    expect(await update(c, "pushed")).toBe(false);
    expect(await update(fresh, "pushed")).toBe(true);
    expect(await update(fresh, "creating")).toBe(false);
    await api.cancel(id);
    expect(await view()).toMatchObject({ phase: "missing", pushed: true });
    await submit({ ...confirm(first), action: "finish" });
    const finish = await claim();
    expect(await update(finish, "creating")).toBe(true);
    expect(await update(finish, "rejected")).toBe(true);
    expect(await view()).toMatchObject({ phase: "missing", attempted: false });
    expect((await api.taskChanges(id)).draft!.current!.id).toBe(draft.id);
  });
  it("stops a confirmed write before push and checks policy at the final fence", async () => {
    const { id, store, pool, ready, submit, claim, update, view, remote } = await setup();
    const a = await ready();
    await submit(confirm(a));
    const c = await claim();
    await submit({ action: "stop", id: a.id, requestId: randomUUID() });
    expect(await update(c, "pushing")).toBe(false);
    expect((await view()).phase).toBe("stopped");
    const b = await ready();
    await submit(confirm(b));
    const next = await claim();
    await pool.query("UPDATE repos SET read_only=true");
    expect(await update(next, "pushing")).toBe(false);
    expect((await view()).phase).toBe("blocked");
    expect((await store.getTask(id))?.status).toBe("completed");
    expect(remote("branch", "--list", branch)).toBe("");
  });
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "requires real passing checks and a fresh independent review, preserving rejected drafts",
    async () => {
      const { id, pool, env, runner, claim, draft, submit, remote, view, api } = await setup();
      const models = new ScriptedModel(() => [
        [
          {
            tool: "submit_review",
            input: {
              verdict: "request_changes",
              summary: "Fix a regression",
              prior_findings: [],
              findings: [
                {
                  title: "Missing case",
                  detail: "Check this path",
                  severity: "major",
                  file: "note",
                  line: 1,
                  suggestion: null,
                },
              ],
            },
          },
        ],
      ]);
      const w = executionWorker(
        env,
        runner,
        "runner",
        createSandboxProvider(env),
        async () => null,
        models,
      );
      const run = async () => {
        await submit(prepare(draft.id));
        await w.publish(await claim(), new AbortController().signal);
        return view();
      };
      const rejected = await run();
      expect(rejected.evidence).toMatchObject({
        review: "blocked",
        findings: ["major · Missing case"],
      });
      expect(rejected.approval).toBeUndefined();
      await pool.query("UPDATE repos SET verify=$1", [
        JSON.stringify(["test -f old && echo '1 passed'", "exit 1", "true"]),
      ]);
      const failed = await run();
      expect(failed.evidence?.checks.map((c) => c.outcome)).toEqual([
        "regression",
        "baseline",
        "partial",
      ]);
      expect(failed.evidence?.review).toBe("skipped");
      expect(models.requests).toHaveLength(1);
      expect((await api.taskChanges(id)).draft!.current!.id).toBe(draft.id);
      expect(remote("branch", "--list", branch)).toBe("");
      await w.close();
    },
    90000,
  );
  it("enforces expected absence at git receive time even when the other commit is our parent", async () => {
    const { env, repo, submit, view, draft, remote, claim, sha } = await setup();
    await submit(prepare(draft.id));
    const { action } = await claim();
    const git = createScmRegistry(env).get("git").publication!(repo.slug);
    const signal = new AbortController().signal;
    const built = await git.build(action, draft, signal);
    const preview = { ...action, commit: built.commit, evidence: { ...evidence, ...built } };
    await expect(
      git.build(preview, draft, signal, async () => {
        remote("update-ref", "refs/heads/" + branch, sha);
      }),
    ).rejects.toThrow();
    expect(await git.head(branch)).toBe(sha);
    expect((await view()).pushed).toBe(false);
    const existing = { ...preview, sourceHead: sha };
    const other = remote("rev-parse", "main^").trim();
    await expect(
      git.build(existing, draft, signal, async () => {
        remote("update-ref", "refs/heads/" + branch, other);
      }),
    ).rejects.toThrow();
    expect(await git.head(branch)).toBe(other);
    await expect(
      git.build({ ...existing, commit: other }, draft, signal, async () => {}),
    ).rejects.toThrow(/Preview/);
    await expect(
      git.build({ ...preview, sourceHead: "a".repeat(40) }, draft, signal),
    ).rejects.toThrow();
  });
  it.each(["github", "gitlab"] as const)(
    "reconciles a lost push and lost %s creation response without a second write",
    async (provider) => {
      const {
        env,
        repo,
        api,
        submit,
        view,
        draft,
        remote,
        claim,
        id,
        models,
        runner,
        store,
        save,
        pool,
        owner,
        sha,
      } = await setup(provider);
      // A focused run and a failed check belong to this draft. Never bring
      // forward results from a baseline, earlier edit or another commit.
      const checkpoint = { draftRevision: draft.id, digest: draft.digest };
      for (const [command, revision, point, exitCode] of [
        ["test focused", sha, checkpoint, 0],
        ["lint", sha, checkpoint, 1],
        ["wrong base", "a".repeat(40), checkpoint, 0],
        ["old revision", sha, { ...checkpoint, draftRevision: randomUUID() }, 0],
        ["old digest", sha, { ...checkpoint, digest: "other" }, 0],
        ["baseline", sha, { ...checkpoint, baseline: true }, 0],
      ] as const) {
        await pool.query(
          `INSERT INTO conversation_executions
          (task_id,turn,tool_call_id,requester_id,repo_id,slug,revision,operation,checkpoint,phase,completed_at,result)
          VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,'completed',now(),$9)`,
          [
            id,
            command,
            owner.id,
            repo.id,
            repo.slug,
            { provider, ref: "main", sha: revision },
            { command, cwd: ".", timeoutSeconds: 60 },
            point,
            {
              exitCode,
              stdout: "private output",
              stderr: "",
              truncated: false,
              warm: false,
              durationMs: 1,
              timing: {},
            },
          ],
        );
      }
      const boxes = createSandboxProvider(env);
      const git = createScmRegistry(env).get("git");
      const adapter = git.publication!(repo.slug);
      let creates = 0,
        pushes = 0,
        losePush = true;
      let request: Awaited<ReturnType<NonNullable<typeof adapter.requests>>>[number] | undefined;
      const run = async () => {
        const c = await claim();
        const providerAdapter = {
          ...git,
          id: provider,
          opensPullRequests: true,
          publication: () => ({
            ...adapter,
            async requests() {
              return request ? [{ ...request, headSha: (await adapter.head(branch))! }] : [];
            },
            async create(action: Publication) {
              creates++;
              request = {
                url: "https://host.test/repo/merge/1",
                number: 1,
                authorLogin: "Fixture",
                title: action.request!.title,
                body: action.request!.body,
                draft: false,
                sameRepo: true,
                state: "open",
                headBranch: branch,
                baseBranch: "main",
                headSha: action.commit!,
              };
              throw Error("lost response");
            },
            build: async (...args: Parameters<typeof adapter.build>) => {
              const r = await adapter.build(...args);
              if (args[3]) pushes++;
              return r;
            },
          }),
        };
        await publishDraft(
          {
            models,
            sandboxes: boxes,
            config: pipelineConfig(env),
            resolveImage: async () => {
              throw Error("Hosted previews must not provision a box");
            },
            mirror: async () => {
              throw Error("Hosted previews must not fetch dependencies");
            },
            authorize: async () => providerAdapter,
            update: async (u) => {
              if (u.phase === "pushed" && losePush) {
                losePush = false;
                throw Error("lost database connection");
              }
              return runner.publicationUpdate(id, "", c.lease, u);
            },
          },
          c,
          new AbortController().signal,
        );
        return view();
      };
      const direct = provider === "github";
      await submit({
        ...prepare(draft.id),
        createRequest: direct ? true : undefined,
        request: { title: "Draft: Script", body: "Update script" },
      });
      const a = await run();
      expect(a.phase, a.issue).toBe(direct ? "queued" : "ready");
      expect(a.request!.title).toBe("Script");
      expect(a.evidence).toMatchObject({
        checks: [],
        review: "skipped",
        timing: { verify: 0, review: 0 },
        chatChecks: [
          { command: "lint", exitCode: 1 },
          { command: "test focused", exitCode: 0 },
        ],
      });
      expect(JSON.stringify(a.evidence)).not.toContain("private output");
      expect([creates, pushes]).toEqual([0, 0]);
      if (!direct) await submit(confirm(a));
      expect((await run()).phase).toBe("uncertain");
      expect(remote("rev-parse", branch).trim()).toBe(a.commit);
      await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
      expect((await run()).phase).toBe("missing");
      await submit({ ...confirm(a), action: "finish" });
      expect((await run()).phase).toBe("uncertain");
      await expect(
        submit({ ...confirm(a), action: "finish" }).then(() =>
          store.claimWork("again", 30000, limits),
        ),
      ).resolves.toBeNull();
      request!.sameRepo = false;
      await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
      expect((await run()).phase).toBe("uncertain");
      request!.sameRepo = true;
      await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
      expect(await run()).toMatchObject({ phase: "published", link: { number: 1 } });
      expect([creates, pushes]).toEqual([1, 1]);
      expect(JSON.stringify(request)).not.toMatch(/Private rationale|credential/);
      const next = await save(id, true);
      await submit(prepare(next.id));
      const second = await run();
      expect(second.phase).toBe("ready");
      expect(second.evidence?.chatChecks).toEqual([]);
      await submit(confirm(second));
      expect(await run()).toMatchObject({ phase: "published", link: { number: 1 } });
      expect([creates, pushes]).toEqual([1, 2]);
      expect(models.requests).toHaveLength(0);
      expect(remote("rev-parse", branch + "^").trim()).toBe(a.commit);
      const events = (await api.listEvents(id)).events.filter((e) => e.type === "publication");
      expect(events.filter((e) => e.payload.progress).map((e) => e.payload.progress)).toEqual([
        { step: "building" },
        { step: "rechecking" },
        { step: "building" },
        { step: "rechecking" },
      ]);
      expect(events[0]?.payload.operation).toBe(
        provider === "github" ? "pull-request" : "merge-request",
      );
      expect(events.at(-1)?.payload.operation).toBe("commit");
      expect(events.filter((e) => !e.payload.progress).map((e) => e.payload.phase)).toEqual([
        "preparing",
        ...(direct ? [] : ["ready"]),
        "queued",
        "pushing",
        "uncertain",
        "reconciling",
        "pushed",
        "missing",
        "finishing",
        "creating",
        "uncertain",
        "reconciling",
        "uncertain",
        "reconciling",
        "published",
        "preparing",
        "ready",
        "queued",
        "pushing",
        "pushed",
        "published",
      ]);
      expect(JSON.stringify(events)).not.toMatch(/Private rationale|credential|hello|Public body/);
      const third = await save(id, true);
      for (const patch of [
        { state: "closed" as const },
        { state: "open" as const, baseBranch: "other" },
        { baseBranch: "main", sameRepo: false },
      ]) {
        Object.assign(request!, patch);
        await submit(prepare(third.id));
        expect((await run()).phase).toBe("blocked");
      }
      remote("update-ref", "refs/heads/main", a.commit!);
      await submit(prepare(third.id));
      expect((await run()).phase).toBe("blocked");
      expect([creates, pushes]).toEqual([1, 2]);
    },
    120000,
  );
});

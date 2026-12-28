import { createScmRegistry } from "@af/adapters";
import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { createClient } from "@af/client/browser";
import {
  type Publication,
  type PublicationAction,
  type PublicationEvidence,
  type PublicationClaim,
  type PublicationUpdate,
  publishDraft,
  StoreError,
} from "@af/core";
import { ScriptedModel } from "@af/core/testing";
import { migrate } from "@af/db";
import { hasTestDatabase } from "@af/db/testing";
import { openGitRepository } from "@af/scm-git";
import { describe, it, expect, afterEach, vi } from "vitest";
import { startConversations } from "../src/conversations";
import { conversationRepositories, type ConversationRepositories } from "../src/repositories";
import { publicationFixture } from "./publication-fixture";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const limits = { max: 2, perUser: 2 };
const branch = "agent-factory/sample";
const prepare = (revision: string) => ({
  action: "prepare" as const,
  requestId: randomUUID(),
  revision,
  branch,
  message: "Update script",
});
const confirm = (a: Pick<Publication, "id" | "approval">) => ({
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
  policy: "host-ci-v1",
  checks: [],
  reviewer: "",
  review: "skipped",
  findings: [],
  timing: { prepare: 1, verify: 0, review: 0 },
};
async function setup(provider: "git" | "github" | "gitlab" = "git") {
  const f = await publicationFixture(provider);
  cleanup.push(() => f.cleanup());
  const { store, owner } = f;
  const { id, draft } = await f.chat();
  const providers: string[] = [provider];
  const app = await buildApp({
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: providers },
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
  const runner = store;
  const claim = async () => (await runner.claimWork("runner", 30000, limits))!.publication!;
  const update = (
    c: PublicationClaim,
    phase: "pushing" | "creating" | "pushed" | "heartbeat" | "rejected",
  ) => runner.publicationUpdate(c.action.taskId, "runner", c.lease, { phase });
  const view = async (target = id) => (await api.taskChanges(target)).draft!.publication!;
  const submit = (input: PublicationAction) => api.publication(id, input);
  const ready = async (target = id, revision = draft.id) => {
    await api.publication(target, {
      ...prepare(revision),
      ...(provider !== "git" && { request: { title: "Update", body: "Public body" } }),
    });
    const c = await claim();
    expect(
      await runner.publicationUpdate(target, "runner", c.lease, { phase: "verified", evidence }),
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
describe.skipIf(!hasTestDatabase)("publication fencing", { timeout: 20_000 }, () => {
  it("prepares plain Git with a snapshot of chat checks and still waits for approval", async () => {
    const { id, runner, draft, submit, claim, view } = await setup("git");
    await submit(prepare(draft.id));
    const { lease } = await claim();
    await runner.publicationUpdate(id, "runner", lease, { phase: "verified", evidence });
    const preview = await view();
    expect(preview.phase).toBe("ready");
    expect(preview.approval).toBeTruthy();
    expect(preview.evidence?.chatChecks).toEqual([]);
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
  it("ends the turn and keeps the draft when the publication it prepared is refused", async () => {
    const { id, api, store, draft, path, sha, ...f } = await setup("gitlab");
    const env = {
      ...f.env,
      AF_GITLAB_ENABLED: true,
      AF_SCM_GITLAB_MODE: "read-write" as const,
    };
    const text = { title: "Update script", body: "Match the example." };
    const models = new ScriptedModel(() => [
      [{ tool: "offer_publication", input: { message: "Update script", ...text } }],
      [{ text: "Ready to push." }],
    ]);
    // As when the requester loses the repository while the model writes the text.
    const write = store.writeConversation.bind(store);
    const written = vi.spyOn(store, "writeConversation").mockImplementation((...input) => {
      if (input[2].kind === "complete") throw new StoreError("conflict", "Refused");
      return write(...input);
    });
    const repositories: ConversationRepositories = (task, signal) => ({
      ...conversationRepositories(store, env)(task, signal),
      // Stands in for the code host, which holds the same commit.
      open: async () => ({
        ...(await openGitRepository(path, sha, signal)),
        revision: { provider: "gitlab", ref: "main", sha },
      }),
    });
    cleanup.push(await startConversations(store, models, env, vi.fn(), { repositories }));
    // They did not say to open a request, so they would see it first.
    await api.sendMessage(id, {
      requestId: randomUUID(),
      text: "Prepare a merge request from the current changes.",
      turn: { intent: "edit", publicationRevision: draft.id },
    });
    const failed = () =>
      vi.waitFor(async () => {
        const task = await api.getTask(id);
        expect(task.status).toBe("failed");
        return task;
      });
    expect((await failed()).error).toContain("Could not prepare publication.");
    expect(written.mock.calls.map(([, , { kind }]) => kind)).toContain("complete");
    const changes = (await api.taskChanges(id)).draft!;
    expect(changes.current!.id).toBe(draft.id);
    expect(changes.publication).toBeUndefined();
  });
  it("asks the code host about the branch when pushing, not when the chat opens", async () => {
    const { id, api, other, store, draft, remote, path, sha, submit } = await setup("git");
    const summary = async () => (await api.taskChangesSummary(id)).draft;
    const files = (await api.taskChanges(id)).files;
    expect(files.length).toBeGreaterThan(0);
    expect((await api.taskChangesSummary(id)).files).toEqual(
      files.map((file) => ({ ...file, diff: null })),
    );
    await expect(other.taskChangesSummary(id)).rejects.toMatchObject({ status: 404 });
    // It says so without the host, which nothing else about the changes can do without.
    await rename(path, path + ".away");
    expect(await summary()).toMatchObject({ publishable: true, headSha: sha });
    await expect(api.taskChanges(id)).rejects.toMatchObject({ status: 403 });
    await rename(path + ".away", path);

    const push = () =>
      api.sendMessage(id, {
        requestId: randomUUID(),
        text: "Push these changes to a new branch with a clear commit message.",
        turn: { intent: "edit", publicationRevision: draft.id },
      });
    const tree = remote("rev-parse", "main^{tree}").trim();
    const moved = remote(
      "-c",
      "user.name=Someone",
      "-c",
      "user.email=someone@example.com",
      "commit-tree",
      tree,
      "-p",
      sha,
      "-m",
      "Someone else's",
    ).trim();
    remote("update-ref", "refs/heads/main", moved);
    expect((await summary())?.headSha).toBe(sha);
    remote("update-ref", "-d", "refs/heads/main");
    await expect(submit(prepare(draft.id))).rejects.toMatchObject({ status: 409 });
    await expect(push()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("no longer on the code host") as string,
    });
    // The agent did not start on any of it.
    expect((await api.getTask(id)).status).toBe("completed");
    expect(await store.listMessages(id, 0)).toEqual([]);
    // A new branch grows from the commit the draft is on, so newer ones are not in its way.
    remote("update-ref", "refs/heads/main", moved);
    expect((await push()).status).toBe("queued");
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
      `ALTER TABLE tasks DROP COLUMN publication_id; DROP TABLE publication_actions,private_publications;
       ALTER TABLE plugin_actions ADD COLUMN awaits uuid; DELETE FROM schema_migrations
       WHERE version IN ('0025_private_publications','0053_push_within_a_turn')`,
    );
    expect(await migrate(pool)).toEqual(["0025_private_publications", "0053_push_within_a_turn"]);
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
    const c = await claim();
    expect(await runner.publicationUpdate(id, "runner", c.lease, { phase: "heartbeat" })).toBe(
      true,
    );
    expect((await view()).phase).toBe("preparing");
    await runner.publicationUpdate(id, "runner", c.lease, { phase: "halt", issue: "incomplete" });
    expect(await view()).toMatchObject({ phase: "blocked", pushed: false });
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
    expect(await store.publicationUpdate(id, "other", c.lease, { phase: "pushing" })).toBe(false);
    expect(await update(c, "pushing")).toBe(true);
    await pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [
      id,
    ]);
    expect(await update(c, "pushed")).toBe(false);
    await store.recoverConversations(2);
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
    const fresh = await claim();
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
  it("goes on after the repository's catalog entry changed, in this version or an older one", async () => {
    const { id, pool, store, ready, submit, claim, update, view } = await setup();
    const a = await ready();
    await pool.query("UPDATE repos SET description='Billing',setup='[\"make\"]'");
    await submit(confirm(a));
    expect(await update(await claim(), "pushing")).toBe(true);
    await pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [
      id,
    ]);
    await store.recoverConversations(2);
    expect((await view()).phase).toBe("uncertain");
    // Older versions kept the checks they ran before a push with the repository.
    await pool.query(
      `UPDATE private_publications SET policy=jsonb_set(policy,'{repo,verify}','["make test"]')`,
    );
    await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
    expect(await update(await claim(), "pushed")).toBe(true);
  });
  it("finishes what an older version prepared, and settles what it pushed", async () => {
    const { id, store, env, repo, submit, view, draft, claim, remote } = await setup();
    const git = createScmRegistry(env).get("git");
    const { signal } = new AbortController();
    const run = async (lost?: PublicationUpdate["phase"]) => {
      const c = await claim();
      const update = async (change: PublicationUpdate) =>
        change.phase !== lost && store.publicationUpdate(id, "runner", c.lease, change);
      await publishDraft({ authorize: async () => git, update }, c, signal);
    };
    await submit(prepare(draft.id));
    const { action, lease } = await claim();
    const transport = git.publication(repo.slug);
    // It ran the checks in a box of its own and had the change reviewed.
    const verified: PublicationEvidence = {
      ...evidence,
      ...(await transport.identity()),
      ...(await transport.build(action, draft, signal)),
      policy: "of-the-repository",
      checks: [{ command: "make test", base: "passed", outcome: "passed" }],
      reviewer: "reviewer",
      review: "passed",
    };
    await store.publicationUpdate(id, "runner", lease, { phase: "verified", evidence: verified });
    await submit(confirm(await view()));
    await run("pushed");
    expect(await view()).toMatchObject({ phase: "uncertain", pushed: false });
    expect(remote("branch", "--list", branch)).toContain(branch);
    await submit({ action: "reconcile", id: action.id, requestId: randomUUID() });
    await run();
    expect(await view()).toMatchObject({ phase: "published", pushed: true });
  });
  it("enforces expected absence at git receive time even when the other commit is our parent", async () => {
    const { env, repo, submit, view, draft, remote, claim, sha } = await setup();
    await submit(prepare(draft.id));
    const { action } = await claim();
    const git = createScmRegistry(env).get("git").publication(repo.slug);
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
  it("offers a request again once a check shows the first attempt never arrived", async () => {
    const { store, pool, owner, env, repo, submit, view, draft, claim, id, runner } =
      await setup("github");
    const git = createScmRegistry(env).get("git");
    const adapter = git.publication(repo.slug);
    let creates = 0;
    let online = false;
    let request: Awaited<ReturnType<NonNullable<typeof adapter.requests>>>[number] | undefined;
    const run = async () => {
      const c = await claim();
      await publishDraft(
        {
          authorize: async () => ({
            ...git,
            id: "github",
            opensPullRequests: true,
            publication: () => ({
              ...adapter,
              async requests() {
                if (creates && !online) throw Error("offline");
                return request ? [request] : [];
              },
              async create(action: Publication) {
                creates++;
                if (!online) throw Error("offline");
                request = {
                  url: "https://host.test/repo/pull/1",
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
                return "sent";
              },
            }),
          }),
          update: (u) => runner.publicationUpdate(id, "runner", c.lease, u),
        },
        c,
        new AbortController().signal,
      );
      return view();
    };
    await submit({
      ...prepare(draft.id),
      createRequest: true,
      request: { title: "Script", body: "Update script" },
    });
    const a = await run();
    expect(await run()).toMatchObject({ phase: "uncertain", pushed: true, attempted: true });
    // A check that cannot reach the host proves nothing.
    await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
    expect(await run()).toMatchObject({ phase: "uncertain", attempted: true });
    online = true;
    await submit({ action: "reconcile", id: a.id, requestId: randomUUID() });
    expect(await run()).toMatchObject({ phase: "missing", attempted: false });
    expect(creates).toBe(1);
    await submit({ ...confirm(a), action: "finish" });
    expect(await store.pushedRequests(owner.id)).toEqual([]);
    expect(await run()).toMatchObject({ phase: "published", link: { number: 1 } });
    expect(creates).toBe(2);
    const { rows } = await pool.query<{ repo_id: string }>(
      "SELECT repo_id FROM tasks WHERE id=$1",
      [id],
    );
    const mine = {
      chatId: id,
      repoId: rows[0]!.repo_id,
      number: 1,
      url: "https://host.test/repo/pull/1",
      title: "Script",
      pushedAt: expect.any(Date) as Date,
    };
    expect(await store.pushedRequests(owner.id)).toMatchObject([mine]);
    expect(await store.pushedRequests(randomUUID())).toEqual([]);
    // One the chat was only started on is not its own work.
    const adopted = (change: string) =>
      pool.query(`UPDATE private_publications SET receipt=${change} WHERE task_id=$1`, [id]);
    await adopted(`receipt||'{"adopted":true}'`);
    expect(await store.pushedRequests(owner.id)).toEqual([]);
    await adopted("receipt-'adopted'");
    await pool.query("UPDATE tasks SET archived_at=now() WHERE id=$1", [id]);
    expect(await store.pushedRequests(owner.id)).toEqual([]);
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
      const git = createScmRegistry(env).get("git");
      const adapter = git.publication(repo.slug);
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
            authorize: async () => providerAdapter,
            update: async (u) => {
              if (u.phase === "pushed" && losePush) {
                losePush = false;
                throw Error("lost database connection");
              }
              return runner.publicationUpdate(id, "runner", c.lease, u);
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
      const published = await api.taskChanges(id);
      expect(published.files).toEqual([]);
      expect(published.draft?.allChanges?.find((f) => f.path === "note")?.diff).toContain("+hello");
      const next = await save(id, true);
      const edited = await api.taskChanges(id);
      expect(edited.files).toHaveLength(1);
      const note = edited.draft?.allChanges?.find((f) => f.path === "note");
      expect(note?.deletions).toBe(0);
      expect(note?.diff).toContain("+next");
      await submit(prepare(next.id));
      const second = await run();
      expect(second.phase).toBe("ready");
      expect(second.evidence?.chatChecks).toEqual([]);
      await submit(confirm(second));
      expect(await run()).toMatchObject({ phase: "published", link: { number: 1 } });
      expect([creates, pushes]).toEqual([1, 2]);
      expect((await api.taskChanges(id)).draft?.allChanges).toEqual(edited.draft?.allChanges);
      expect(remote("rev-parse", branch + "^").trim()).toBe(a.commit);
      const events = (await api.listEvents(id)).events.filter((e) => e.type === "publication");
      expect(events[0]?.payload.operation).toBe(
        provider === "github" ? "pull-request" : "merge-request",
      );
      expect(events.at(-1)?.payload.operation).toBe("commit");
      expect(events.map((e) => e.payload.phase)).toEqual([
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
      // Another commit on the open request has to follow the last one there.
      const own = remote("rev-parse", branch).trim();
      const theirs = remote(
        "-c",
        "user.name=Someone",
        "-c",
        "user.email=someone@example.com",
        "commit-tree",
        own + "^{tree}",
        "-p",
        own,
        "-m",
        "Someone else's",
      ).trim();
      remote("update-ref", "refs/heads/" + branch, theirs);
      await expect(submit(prepare(third.id))).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("has changed") as string,
      });
      remote("update-ref", "refs/heads/" + branch, own);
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

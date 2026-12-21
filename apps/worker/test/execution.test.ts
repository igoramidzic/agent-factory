import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildApp } from "@af/api";
import { createTokenAuth } from "@af/api/auth";
import { createSecretRunnerAuth } from "@af/api/runner-auth";
import {
  loadEnv,
  managedWorkspaceRoute,
  content,
  type DraftContent,
  type ExecutionCommand,
  type ExecutionResult,
  type ExecutionUpdate,
} from "@af/core";
import { createGitFixture } from "@af/core/testing";
import { migrate, syncCatalog, appliedMigrations } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, it, expect, vi, describe } from "vitest";
import { RemoteStore } from "../src/remote-store";
import { createSandboxProvider } from "../src/providers";
import { executionWorker } from "../src/execution";
import { Dispatcher } from "../src/dispatcher";
import { Worker } from "../src/worker";
import { serviceFiles } from "./service-fixture";
import { publicationFixture } from "./publication-fixture";
import { hasMirrorImages, mirrorFixture } from "./pnpm-mirror-fixture";

const limits = { max: 1, perUser: 1 };
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(provider = "git" as "git" | "gitlab", files: Record<string, string> = {}) {
  const git = await createGitFixture({
    ...files,
    "src/auth.js": "original\n",
    "fail.test.cjs": 'require("node:assert").equal(42,43)',
  });
  const db = await createTestDatabase();
  const { store, pool } = db;
  cleanup.push(
    () => git.cleanup(),
    () => db.cleanup(),
  );
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: provider },
      users: [{ email: "owner@example.com", name: "Owner", admin: false, scm: {} }],
      tlas: [
        {
          key: "DEV",
          name: "dev",
          description: "",
          members: ["owner@example.com"],
          submission: "members",
          repos: [
            {
              name: "auth",
              slug: git.path,
              description: "",
              aliases: [],
              setup: ["touch ready"],
              readOnly: true,
            },
          ],
        },
      ],
    },
    { scmProvider: provider },
  );
  const user = (await store.findUserByEmail("owner@example.com"))!;
  const repo = (await store.listReposForUser(user.id))[0]!;
  const task = await store.createTask({
    requesterId: user.id,
    repo,
    prompt: "private",
    title: "check",
    options: { workflow: "conversation" },
  });
  const revision = { provider, ref: "main", sha: git.head };
  const queue = async (
    command = "node -v",
    options: Partial<ExecutionCommand> = {},
    target = task,
    proposal?: DraftContent,
    baseline = false,
  ) => {
    const owner = "conversation:" + randomUUID();
    expect((await store.claimConversation(owner, 30000, 1))?.id).toBe(target.id);
    expect(
      await store.writeConversation(target.id, owner, {
        kind: "revision",
        revision,
        pin: true,
        slug: repo.slug,
      }),
    ).toBe(true);
    const active = (await store.workingDraft((await store.getTask(target.id))!)).draft;
    const request = {
      kind: "execute" as const,
      slug: repo.slug,
      headSha: git.head,
      request: {
        digest: active?.digest,
        draftRevision: active?.id,
        ...(baseline && { baseline }),
        ...(proposal && {
          edit: {
            edits: [
              {
                action: "create" as const,
                path: proposal.files[0]!.path,
                old_text: null,
                new_text: proposal.files[0]!.after,
              },
            ],
          },
        }),
        operation: { cwd: ".", command, timeoutSeconds: 15, ...options },
        toolCallId: randomUUID(),
        revision,
      },
      checkpoint: {
        ...(proposal && { proposal, editAllowed: true }),
        startedAt: Date.now(),
        through: 0,
        citations: [],
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
        timing: { firstTokenMs: 1, firstReadMs: 2, firstAnswerMs: null },
      },
    };
    expect(await store.writeConversation(target.id, owner, request)).toBe(true);
    expect(await store.writeConversation(target.id, owner, request)).toBe(false);
  };
  const results = async () =>
    (await store.executionContext(task.id, 1)).receipts.map((r) => r.result);
  return { git, task, queue, store, pool, results, repo, user };
}

describe.skipIf(!hasTestDatabase)("private executions", () => {
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "starts fresh private services on cold and warm runs and never launches after startup fails",
    async () => {
      const { queue, results, git, store, task, pool } = await fixture("git", serviceFiles);
      await pool.query("UPDATE repos SET setup=NULL");
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_DB_SCHEMA: "t" + randomUUID().replaceAll("-", ""),
        AF_DATA_DIR: join(git.path, ".scratch"),
        AF_SANDBOX_IMAGE: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
        AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME,
        AF_RUNNER_MAX_WARM: "1",
      });
      const boxes = createSandboxProvider(env);
      const worker = executionWorker(env, store, "runner", boxes, async () => null);
      cleanup.push(() => worker.close());
      const services = ["postgres", "redis"];
      for (const phase of ["checkout", "reused", "failed"]) {
        await queue("node --test services.test.cjs");
        const claim = (await store.claimWork("runner", 30000, worker.limits))!.execution!;
        if (phase === "failed") {
          const create = boxes.create.bind(boxes);
          vi.spyOn(boxes, "create").mockImplementationOnce(async (spec) => ({
            ...(await create(spec)),
            async startServices() {
              throw Error("private runtime details");
            },
          }));
        }
        await worker.run(claim, new AbortController().signal);
        const result = (await results()).at(-1)!;
        const events = (await store.listEvents(task.id, 0, 100)).filter(
          (e) => e.payload.executionId === claim.id,
        );
        const phases = events.map((e) => e.payload.phase);
        expect(events.find((e) => e.payload.phase === "services")?.payload.services).toEqual(
          services,
        );
        expect(JSON.stringify([events, result])).not.toMatch(
          /private runtime details|postgres:\/\//,
        );
        if (phase === "failed") {
          expect(phases).not.toContain("running");
          expect(phases).not.toContain("checkout");
          expect(result).toMatchObject({
            warm: true,
            failure: "setup",
            setupFailure: { reason: "service", services },
            exitCode: null,
            durationMs: null,
          });
        } else {
          expect(phases).toContain(phase);
          expect(phases.indexOf("services")).toBeLessThan(phases.indexOf("running"));
          expect(result).toMatchObject({ warm: phase === "reused", exitCode: 0, services });
          expect(result.stdout).toContain("fresh databases");
        }
      }
      expect(await boxes.list!()).toHaveLength(0);
    },
    120000,
  );
  it.skipIf(
    !process.env.AF_TEST_SANDBOX_RUNTIME ||
      !process.env.AF_TEST_PNPM_FIXTURE ||
      !process.env.AF_TEST_PNPM_IMAGE,
  )(
    "reruns the same focused check on a saved draft in a new turn after replacing an incomplete image",
    async () => {
      const fixture = await publicationFixture("git", true);
      cleanup.push(() => fixture.cleanup());
      const { store, owner, repo, env, sha } = fixture;
      const { id, draft } = await fixture.chat();
      const command = "pnpm exec vitest run focused.test.js";
      const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 };
      for (const [index, tag] of ["no-cache", "ready"].entries()) {
        const turn = index + 2;
        const service = "conversation:" + randomUUID();
        env.AF_SANDBOX_IMAGE = process.env.AF_TEST_PNPM_IMAGE + ":" + tag;
        const worker = executionWorker(
          env,
          store,
          "runner",
          createSandboxProvider(env),
          async () => null,
        );
        cleanup.push(() => worker.close());
        await store.postMessage(id, "Run the same test", randomUUID(), { intent: "edit" });
        expect((await store.claimConversation(service, 30000, 1))?.id).toBe(id);
        const through = (await store.listMessages(id, 0)).at(-1)!.seq;
        expect(
          await store.writeConversation(id, service, {
            kind: "execute",
            slug: repo.slug,
            headSha: sha,
            request: {
              revision: { provider: "git", sha, ref: "main" },
              operation: { command, cwd: ".", timeoutSeconds: 30 },
              draftRevision: draft.id,
              digest: draft.digest,
              toolCallId: randomUUID(),
            },
            checkpoint: {
              through,
              startedAt: Date.now(),
              usage,
              citations: [],
              timing: { firstTokenMs: 0, firstReadMs: 0, firstAnswerMs: null },
            },
          }),
        ).toBe(true);
        const claim = (await store.claimWork("runner", 30000, worker.limits))!.execution!;
        await worker.run(claim, new AbortController().signal);
        await worker.close();
        expect((await store.claimConversation(service, 30000, 1))?.id).toBe(id);
        const { receipts } = await store.executionContext(id, turn);
        const current = receipts.filter((r) => r.turn === turn);
        expect(current).toHaveLength(1);
        const result = current[0]!.result;
        if (index === 0)
          expect(result).toMatchObject({
            failure: "setup",
            exitCode: null,
            durationMs: null,
            setupFailure: { reason: "metadata" },
          });
        else {
          expect(result.exitCode).toBe(0);
          expect(result.stdout + result.stderr).toMatch(/Tests\s+1 passed/);
        }
        expect(
          await store.writeConversation(id, service, {
            kind: "complete",
            through,
            messages: [],
            usage,
            text: result.failure ? "Tests did not run." : "One passed.",
          }),
        ).toBe(true);
        expect((await store.taskDraft(id, owner.id, sha)).draft?.current).toMatchObject({
          id: draft.id,
          digest: draft.digest,
        });
      }
    },
    60000,
  );
  it.skipIf(!hasMirrorImages)(
    "imports approved pnpm data once, then drops the warm setup on revocation",
    async () => {
      const read = (name: string) =>
        readFile(join(process.env.AF_TEST_PNPM_FIXTURE!, name), "utf8");
      const { repo, queue, store, pool, results, git } = await fixture("git", {
        "package.json": await read("package.json"),
        "pnpm-lock.yaml": await read("pnpm-lock.yaml"),
        "focused.test.js": 'import {it,expect} from "vitest"; it("adds",()=>expect(1+1).toBe(2));',
      });
      await pool.query("UPDATE repos SET setup=$1", [JSON.stringify(["pnpm install"])]);
      const mirror = await mirrorFixture(repo.id);
      cleanup.push(() => mirror.cleanup());
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_DATA_DIR: join(git.path, ".scratch"),
        AF_DB_SCHEMA: "t" + randomUUID().replaceAll("-", ""),
        AF_SANDBOX_IMAGE: process.env.AF_TEST_PNPM_IMAGE + ":no-cache",
        AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME,
        AF_PNPM_MIRROR_POLICY: mirror.file,
      });
      const worker = executionWorker(
        env,
        store,
        "runner",
        createSandboxProvider(env),
        async () => null,
      );
      cleanup.push(() => worker.close());
      async function run() {
        await queue("pnpm exec vitest run focused.test.js");
        const claim = (await store.claimWork("runner", 30000, worker.limits))!.execution!;
        await worker.run(claim, new AbortController().signal);
        return (await results()).at(-1)!;
      }
      for (const warm of [false, true]) {
        const check = await run();
        expect(check).toMatchObject({ warm, exitCode: 0 });
        expect(check.stdout + check.stderr).toMatch(/Tests\s+1 passed/);
        expect(JSON.stringify(check)).not.toContain("mirror.example.org");
      }
      await mirror.write([]);
      expect(await run()).toMatchObject({
        failure: "setup",
        setupFailure: { reason: "metadata" },
        warm: false,
        durationMs: null,
      });
      expect(mirror.request).toHaveBeenCalledTimes(1);
    },
    90000,
  );
  it.skipIf(
    !process.env.AF_TEST_SANDBOX_RUNTIME ||
      !process.env.AF_TEST_PNPM_FIXTURE ||
      !process.env.AF_TEST_PNPM_IMAGE,
  )(
    "restores a saved Vitest check across missing metadata, missing packages, image replacement and lockfile changes",
    async () => {
      const read = (name: string) =>
        readFile(join(process.env.AF_TEST_PNPM_FIXTURE!, name), "utf8");
      const lock = await read("pnpm-lock.yaml");
      const { queue, store, pool, task, git, results } = await fixture("git", {
        "package.json": await read("package.json"),
        "pnpm-lock.yaml": lock,
      });
      const revision = { provider: "git" as const, ref: "main", sha: git.head };
      const image = process.env.AF_TEST_PNPM_IMAGE;
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_DB_SCHEMA: "t" + randomUUID().replaceAll("-", ""),
        AF_DATA_DIR: join(git.path, ".scratch"),
        AF_SANDBOX_IMAGE: image + ":ready",
        AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME,
        AF_CONVERSATION_EDITS: "true",
        AF_RUNNER_MAX_WARM: "2",
        AF_VERIFY_TIMEOUT_SECONDS: "25",
      });
      const boxes = createSandboxProvider(env);
      const runner = () => executionWorker(env, store, "runner", boxes, async () => null);
      let worker = runner();
      cleanup.push(() => worker.close());
      const setup = [
        "echo password=planted-in-setup >&2",
        "pnpm install --frozen-lockfile --ignore-scripts",
      ];
      await pool.query("UPDATE repos SET read_only=false, setup=$1", [JSON.stringify(setup)]);
      const check = "pnpm exec vitest run focused.test.js";
      const history = () => store.taskDraft(task.id, task.requesterId, git.head);
      async function run(proposal?: DraftContent, baseline = false) {
        await queue(proposal ? "Private file edit" : check, {}, task, proposal, baseline);
        const claim = (await store.claimWork("runner", 30000, worker.limits))!.execution!;
        await worker.run(claim, new AbortController().signal);
        const result = (await results()).at(-1)!;
        if (process.env.AF_TEST_TIMINGS && !proposal)
          process.stdout.write(
            [
              "private check",
              result.setupFailure?.reason ?? result.exitCode,
              result.warm,
              result.timing.restoreMs,
              result.timing.setupMs,
              result.durationMs,
            ].join(" ") + "\n",
          );
        const events = (await store.listEvents(task.id, 0, 500)).filter(
          (e) => e.payload.executionId === claim.id,
        );
        expect(JSON.stringify(events)).not.toMatch(
          /planted-in-setup|pnpm-cache|pnpm-store|registry.npmjs|\/home\/node/,
        );
        expect(events.filter((e) => e.payload.phase === "running")).toHaveLength(
          result.failure ? 0 : 1,
        );
        if (proposal || result.warm)
          expect(events.some((e) => e.payload.phase === "setup")).toBe(false);
        else {
          const steps = events.filter((e) => e.payload.phase === "setup");
          expect(steps.map((e) => e.payload.progress)).toEqual(
            [1, 2].map((step) => ({ step, total: 2, timeoutMs: 25000 })),
          );
          if (!baseline)
            expect(events.find((e) => e.payload.phase === "restoring")!.seq).toBeLessThan(
              steps[0]!.seq,
            );
        }
        return result;
      }
      async function save(expected: number, updateLock = false) {
        const draft = content(revision, randomUUID(), [
          {
            path: "focused.test.js",
            mode: "100644",
            before: null,
            after:
              'import {it,expect} from "vitest"; it("adds",()=>expect(1+1).toBe(' +
              expected +
              "));",
          },
          ...(updateLock
            ? [
                {
                  path: "pnpm-lock.yaml",
                  mode: "100644" as const,
                  before: lock,
                  after: lock + "\n# another lockfile revision\n",
                },
              ]
            : []),
        ]);
        expect((await run(draft)).exitCode).toBe(0);
        const owner = "conversation:" + randomUUID();
        await store.claimConversation(owner, 30000, 1);
        expect(
          await store.writeConversation(task.id, owner, {
            kind: "complete",
            through: 0,
            saveDraft: draft.id,
            messages: [],
            text: "Saved",
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
          }),
        ).toBe(true);
        await store.postMessage(task.id, "Check it");
        return draft;
      }
      const draft = await save(3);
      const saved = await history();
      expect(saved.files[0]?.path).toBe("focused.test.js");
      for (const [tag, reason] of [
        ["no-cache", "metadata"],
        ["no-store", "package"],
      ]) {
        env.AF_SANDBOX_IMAGE = image + ":" + tag;
        const miss = await run();
        expect(miss).toMatchObject({
          failure: "setup",
          setupFailure: { reason },
          stdout: "",
          stderr: "",
          durationMs: null,
          exitCode: null,
          warm: false,
        });
        expect(miss.timing.setupMs).toBeLessThan(10000);
        const reloaded = await history();
        expect(reloaded.files).toEqual(saved.files);
        expect(reloaded.draft?.checks[0]).toMatchObject({
          current: true,
          revision: draft.id,
          digest: draft.digest,
        });
      }
      env.AF_SANDBOX_IMAGE = image + ":ready";
      const failed = await run();
      expect(failed).toMatchObject({ exitCode: 1, warm: false });
      expect(failed.stdout + failed.stderr).toMatch(/AssertionError/);
      expect(failed.stdout + failed.stderr).toMatch(/Tests\s+1 failed/);
      const comparison = await run(undefined, true);
      expect(comparison).toMatchObject({ exitCode: 1, warm: false });
      expect(comparison.stdout + comparison.stderr).toMatch(/No test files/);
      expect((await history()).draft?.checks[0]).toMatchObject({ baseline: true, current: false });
      await save(2);
      const pass = async (warm: boolean) => {
        const result = await run();
        expect(result).toMatchObject({ exitCode: 0, warm });
        expect(result.stdout + result.stderr).toMatch(/Tests\s+1 passed/);
      };
      await pass(false);
      await pass(true);
      await worker.close();
      expect(await boxes.list!()).toHaveLength(0);
      worker = runner();
      await pass(false);
      const changed = await save(2, true);
      await pass(false);
      expect((await history()).draft?.checks[0]).toMatchObject({
        current: true,
        digest: changed.digest,
        revision: changed.id,
      });
    },
    180000,
  );
  it.each(["lost", "cancelled", "access"])(
    "fences a %s runner between setup steps",
    async (reason) => {
      const { queue, store, pool, task, git, results } = await fixture();
      await queue();
      const { lease } = (await store.claimWork("runner", 30000, limits))!.execution!;
      const update = (msg: ExecutionUpdate) => store.executionUpdate(task.id, "runner", lease, msg);
      await update({ phase: "checkout" });
      const step = (step: number) =>
        update({ phase: "setup", progress: { step, total: 2, timeoutMs: 20000 } });
      expect(await step(2)).toBe("lost");
      expect(await step(1)).toBe("ok");
      expect(await step(1)).toBe("lost");
      expect(await update({ phase: "running", actualSha: git.head })).toBe("lost");
      if (reason === "lost") {
        await pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second'");
        await store.recoverExpired(1);
      } else if (reason === "access") await pool.query("DELETE FROM tla_members");
      else await store.requestCancel(task.id);
      expect(await step(2)).toBe(reason);
      await update({
        phase: "finish",
        result: {
          failure: "setup",
          durationMs: null,
          stdout: "",
          stderr: "",
          truncated: false,
          timing: {},
          warm: false,
          exitCode: null,
        },
      });
      expect(await results()).toMatchObject([
        {
          failure: reason === "lost" ? "infrastructure" : reason,
          exitCode: null,
          durationMs: null,
        },
      ]);
      expect(await store.claimWork("new", 30000, limits)).toBeNull();
    },
  );
  it("upgrades an existing chat, fences a lost runner and never replays ambiguous work", async () => {
    const { store, pool, task, git, queue, results } = await fixture();
    await pool.query(
      "ALTER TABLE tasks DROP COLUMN execution_id; DROP TABLE conversation_executions; DELETE FROM schema_migrations WHERE version='0023_conversation_executions'",
    );
    expect(await migrate(pool)).toEqual(["0023_conversation_executions"]);
    await queue();
    expect(await store.claimNextTask("legacy", 5000)).toBeNull();
    expect(await store.claimConversation("conversation:two", 5000, 1)).toBeNull();
    expect(await store.reserveRunnerStart(task.id, 1, 30000)).toBeTruthy();
    const concurrent = await store.createTask({
      requesterId: task.requesterId,
      repo: (await store.listReposForUser(task.requesterId))[0]!,
      prompt: "second",
      title: "second",
      options: {},
    });
    expect(await store.reserveRunnerStart(concurrent.id, 2, 30000, 1)).toBeNull();
    await store.requestCancel(concurrent.id);
    expect(await store.reserveRunnerStart(task.id, 1, 30000)).toBeNull();
    const claims = await Promise.all(
      ["one", "two"].map((id) => store.claimWork(id, 10000, limits)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    const claim = claims.find(Boolean)!.execution!;
    const owner = claims[0] ? "one" : "two";
    const update = (msg: ExecutionUpdate) =>
      store.executionUpdate(task.id, owner, claim.lease, msg);
    expect(await update({ phase: "heartbeat" })).toBe("ok");
    expect(await update({ phase: "running", actualSha: git.head })).toBe("lost");
    expect(await update({ phase: "checkout" })).toBe("ok");
    expect(await update({ phase: "setup" })).toBe("ok");
    const starting: ExecutionUpdate = { phase: "services", services: ["redis"] };
    expect(await update(starting)).toBe("lost");
    expect(await update({ phase: "copying" })).toBe("ok");
    expect(await update(starting)).toBe("ok");
    expect(await update(starting)).toBe("lost");
    expect(await update({ phase: "copying" })).toBe("lost");
    expect(await update({ phase: "running", actualSha: "a".repeat(40) })).toBe("lost");
    expect(await update({ phase: "running", actualSha: git.head })).toBe("ok");
    const chunk = { phase: "output", stream: "stdout", batch: 1, text: "evidence" } as const;
    await update({ ...chunk, text: "evidence\napi_key=forgedsecret" });
    await update(chunk);
    await pool.query("UPDATE tasks SET lease_expires_at=now()-interval '1 second'");
    expect(await update(chunk)).toBe("lost");
    expect(await store.recoverExpired(5)).toBe(1);
    expect((await results())[0]?.failure).toBe("uncertain");
    expect((await results())[0]).toMatchObject({
      stdout: "evidence\n[redacted]",
      truncated: true,
      actualSha: git.head,
    });
    expect(await store.claimWork(owner, 5000, limits)).toBeNull();
    expect(
      (await store.listEvents(task.id, 0, 100)).filter((e) => e.payload.phase === "output"),
    ).toHaveLength(1);
    await queue();
    await pool.query("UPDATE tasks SET queued_at=now()-interval '31 minutes'");
    await store.recoverConversations(1);
    expect((await results()).at(-1)?.failure).toBe("expired");
    await queue();
    await pool.query("UPDATE repos SET active=false");
    expect(await store.claimWork(owner, 5000, limits)).toBeNull();
    expect((await results()).at(-1)?.failure).toBe("access");
  });
  it("refuses to run an existing isolated command as a dev process after a mode switch", async () => {
    const { store, queue, results, repo, pool } = await fixture("gitlab");
    await pool.query("UPDATE repos SET read_only=false WHERE id=$1", [repo.id]);
    await queue();
    const claim = await store.claimWork("dev-job", 30000, {
      ...limits,
      drafts: true,
      devProcessRepos: [repo.slug],
    });
    expect(claim).toBeNull();
    expect((await results()).at(-1)?.failure).toBe("access");
  });

  it("scopes remote GitLab access and result writes to the active command lease", async () => {
    const { pool, task, store, queue, user, results } = await fixture("gitlab");
    const token = "private-runner-test-token-only";
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      runners: {
        auth: createSecretRunnerAuth(token),
        migrations: () => appliedMigrations(pool),
        executionLimits: limits,
        gitlabToken: async (id) => (id === user.id ? "gitlab-credential" : null),
      },
    });
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => app.close());
    const remote = (workerId: string) =>
      new RemoteStore({ url, token: async () => token, workerId });
    await queue();
    expect(
      await remote("no-private-route").claimWork("", 30000, { ...limits, workspaceRoutes: [] }),
    ).toBeNull();
    expect(
      await store.claimWork("draft-job", 30000, {
        ...limits,
        drafts: true,
        gitlabDraftsOnly: true,
      }),
    ).toBeNull();
    const runner = remote("runner");
    const claim = await runner.claimWork("", 30000, limits);
    expect(claim?.execution?.workspaceRoute).toEqual(managedWorkspaceRoute);
    expect(JSON.stringify(claim)).not.toContain("private");
    const lease = claim!.execution!.lease;
    expect(await runner.executionToken(task.id, lease)).toBe("gitlab-credential");
    await expect(remote("other").executionToken(task.id, lease)).rejects.toThrow();
    await expect(runner.getTask(task.id)).rejects.toThrow();
    await expect(runner.appendEvent(task.id, "execution", {})).rejects.toThrow();
    expect(await remote("other").executionUpdate(task.id, "", lease, { phase: "heartbeat" })).toBe(
      "lost",
    );
    const update = (change: ExecutionUpdate) => runner.executionUpdate(task.id, "", lease, change);
    expect(await update({ phase: "reused" })).toBe("ok");
    const forged: ExecutionResult = {
      exitCode: 0,
      warm: true,
      stdout: "forged",
      stderr: "",
      durationMs: 1,
      timing: {},
      truncated: false,
    };
    expect(await update({ phase: "finish", result: forged })).toBe("lost");
    await pool.query("DELETE FROM tla_members");
    expect(await update({ phase: "heartbeat" })).toBe("access");
    await update({ phase: "finish", result: forged });
    expect(await results()).toMatchObject([{ failure: "access", stdout: "" }]);
    expect(await update({ phase: "heartbeat" })).toBe("lost");
  });
  it("requires both RPC peers to opt into GitLab draft claims and binds capture to the lease", async () => {
    const { pool, git, task, store, queue } = await fixture("gitlab");
    await pool.query("UPDATE repos SET read_only=false");
    const token = "private-draft-rpc-token";
    const caps = { ...limits, drafts: true };
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      runners: {
        auth: createSecretRunnerAuth(token),
        migrations: () => appliedMigrations(pool),
        executionLimits: caps,
      },
    });
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => app.close());
    const runner = new RemoteStore({ url, token: async () => token, workerId: "leased" });
    const proposal = content({ provider: "gitlab", ref: "main", sha: git.head }, randomUUID(), [
      { path: "note.txt", mode: "100644", before: null, after: "private" },
    ]);
    await queue("Private file edit", {}, task, proposal);
    expect(await runner.claimWork("", 30000, limits)).toBeNull();
    const claim = (await runner.claimWork("", 30000, caps))!.execution!;
    expect(claim.proposal).toEqual(proposal);
    const update = (msg: ExecutionUpdate) => runner.executionUpdate(task.id, "", claim.lease, msg);
    await update({ phase: "reused" });
    await update({ phase: "running", actualSha: git.head });
    await update({ phase: "progress", step: "capturing" });
    const done: ExecutionUpdate = {
      phase: "finish",
      result: {
        exitCode: 0,
        actualSha: git.head,
        warm: true,
        stdout: "",
        stderr: "",
        durationMs: 5,
        timing: { captureMs: 2 },
        truncated: false,
      },
    };
    expect(await update(done)).toBe("lost");
    expect(await update({ ...done, captured: proposal.digest })).toBe("ok");
    expect((await store.workingDraft((await store.getTask(task.id))!)).draft).toEqual(proposal);
    expect(await update({ ...done, captured: proposal.digest })).toBe("lost");
  });
  it("dispatches queued commands without appending launch diagnostics or claiming a background pipeline", async () => {
    const { store, queue, task } = await fixture();
    await queue();
    let calls = 0;
    const dispatcher = new Dispatcher({
      store,
      launch: async () => {
        if (++calls === 1) throw new Error("private launch error");
        return "private-job-id";
      },
      maxRunners: 1,
      perUser: 1,
      maxAttempts: 1,
      startGraceMs: 60000,
      pollMs: 30,
      retryMs: 50,
      log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
    });
    await dispatcher.start();
    try {
      await vi.waitFor(() => expect(calls).toBe(2));
    } finally {
      await dispatcher.stop();
    }
    expect((await store.queueSnapshot(1)).queued[0]).toMatchObject({
      execution: true,
      pending: true,
    });
    const events = await store.listEvents(task.id, 0, 100);
    expect(JSON.stringify(events)).not.toMatch(/private launch error|private-job-id|step.started/);
    await store.requestCancel(task.id);
    expect((await store.queueSnapshot(1)).queued).toHaveLength(0);
  });
  it("never requests a disabled GitLab credential or falls back to a service token on denial", async () => {
    const { store, queue, results, git } = await fixture("gitlab");
    const personal = vi.fn(async () => "personal-test-token");
    const fetch = vi.fn(async () => new Response("unavailable", { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    try {
      for (const enabled of [false, true]) {
        const env = loadEnv({
          AF_PROFILE: "cloud",
          AF_GITHUB_ENABLED: "false",
          AF_GITLAB_ENABLED: String(enabled),
          AF_GITLAB_SIGNIN: "true",
          GITLAB_TOKEN: "unused-token",
          AF_SCM_GITLAB_URL: "https://gitlab.example.com",
          AF_SANDBOX_PROVIDER: "docker",
        });
        const boxes = createSandboxProvider(env);
        const create = vi
          .spyOn(boxes, "create")
          .mockRejectedValue(new Error("unexpected provision"));
        const runner = executionWorker(env, store, "worker", boxes, personal);
        await queue();
        const claim = (await store.claimWork("worker", 30000, limits))!.execution!;
        await runner.run(
          { ...claim, repo: { ...claim.repo, slug: "group/project" } },
          new AbortController().signal,
        );
        await runner.close();
        expect((await results()).at(-1)?.failure).toBe("access");
        expect(create).not.toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledTimes(Number(enabled));
        expect(personal).toHaveBeenCalledTimes(Number(enabled));
      }
      expect(fetch).toHaveBeenCalledWith(
        "https://gitlab.example.com/api/v4/projects/group%2Fproject/repository/commits/" + git.head,
        expect.objectContaining({
          method: "GET",
          headers: { Authorization: "Bearer personal-test-token" },
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "reconstructs exact edits after box replacement without persisting setup or test writes",
    async () => {
      const { git, repo, task, store, pool, results } = await fixture();
      await pool.query("UPDATE repos SET read_only=false,setup=$1", [
        JSON.stringify(["echo incidental >src/auth.js; touch ready"]),
      ]);
      const revision = { provider: "git" as const, ref: "main", sha: git.head };
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_DB_SCHEMA: "t" + randomUUID().replaceAll("-", ""),
        AF_DATA_DIR: join(git.path, ".scratch"),
        AF_SANDBOX_IMAGE: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
        AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME,
        AF_CONVERSATION_EDITS: "true",
        AF_RUNNER_MAX_WARM: "2",
      });
      const boxes = createSandboxProvider(env);
      const runner = () => executionWorker(env, store, "runner", boxes, async () => null);
      let worker = runner();
      cleanup.push(() => worker.close());
      let draft: DraftContent | undefined;
      async function run(command: string, after?: string) {
        const owner = "conversation:" + randomUUID();
        expect((await store.claimConversation(owner, 30000, 1))?.id).toEqual(task.id);
        await store.writeConversation(task.id, owner, {
          kind: "revision",
          revision,
          pin: true,
          slug: repo.slug,
        });
        const proposal = after
          ? content(revision, randomUUID(), [
              { path: "src/auth.js", mode: "100644", before: "original\n", after },
            ])
          : undefined;
        const edit = after
          ? {
              edits: [
                {
                  path: "src/auth.js",
                  action: "replace" as const,
                  old_text: draft?.files[0]?.after ?? "original\n",
                  new_text: after,
                },
              ],
            }
          : undefined;
        await store.writeConversation(task.id, owner, {
          kind: "execute",
          slug: repo.slug,
          headSha: git.head,
          request: {
            revision,
            toolCallId: randomUUID(),
            operation: { command, cwd: ".", timeoutSeconds: 20 },
            edit,
            digest: draft?.digest,
            draftRevision: draft?.id,
          },
          checkpoint: {
            editAllowed: true,
            proposal,
            through: 0,
            startedAt: Date.now(),
            usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
            citations: [],
            timing: { firstTokenMs: 0, firstReadMs: 0, firstAnswerMs: null },
          },
        });
        expect(await store.claimWork("legacy", 30000, limits)).toBeNull();
        const claim = (await store.claimWork("runner", 30000, worker.limits))!.execution!;
        expect(claim.draft).toEqual(draft);
        await worker.run(claim, new AbortController().signal);
        if (proposal) draft = proposal;
        return (await results()).at(-1);
      }
      expect(await run("Private file edit", "throw Error('draft failure')\n")).toMatchObject({
        exitCode: 0,
        warm: false,
      });
      const failure = await run("test -e ready && node src/auth.js");
      expect(failure?.exitCode).toBe(1);
      expect(failure?.stderr).toContain("draft failure");
      expect(await run("Private file edit", "console.log('fixed')\n")).toMatchObject({
        exitCode: 0,
        warm: true,
      });
      const first = await run("node src/auth.js && echo wrong > src/auth.js && touch stray");
      expect(first).toMatchObject({ exitCode: 0, warm: false, stdout: "fixed\n" });
      expect(await run("test ! -f stray && node src/auth.js")).toMatchObject({
        exitCode: 0,
        warm: true,
        stdout: "fixed\n",
      });
      // Simulate damage to the warm volume copy before its validation.
      const originalCreate = boxes.create.bind(boxes);
      const prepare = vi.spyOn(boxes, "create").mockImplementationOnce(async (options) => {
        const box = await originalCreate(options);
        await box.exec("git rm -q -f -- src/auth.js");
        return box;
      });
      expect(await run("node src/auth.js")).toMatchObject({
        exitCode: 0,
        warm: false,
        stdout: "fixed\n",
      });
      expect(prepare).toHaveBeenCalledTimes(3);
      prepare.mockRestore();
      await worker.close();
      expect(await boxes.list!()).toHaveLength(0);
      env.AF_RUNNER_MAX_WARM = 0;
      worker = runner();
      expect(await run("test ! -f stray && node src/auth.js")).toMatchObject({
        exitCode: 0,
        warm: false,
        stdout: "fixed\n",
      });
      expect(await boxes.list!()).toHaveLength(0);
      const taskNow = await store.getTask(task.id);
      expect((await store.workingDraft(taskNow!)).draft).toEqual(draft);
    },
    120000,
  );
  it.skipIf(!process.env.AF_TEST_SANDBOX_RUNTIME)(
    "executes pinned, credential-free, disposable commands and cancels active processes",
    async () => {
      const { git, task, store, queue, results, pool, repo } = await fixture();
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_DB_SCHEMA: "t" + randomUUID().replaceAll("-", ""),
        AF_DATA_DIR: join(git.path, ".scratch"),
        AF_SANDBOX_IMAGE: process.env.AF_TEST_SANDBOX_IMAGE ?? "docker.io/library/node:24-bookworm",
        AF_SANDBOX_RUNTIME: process.env.AF_TEST_SANDBOX_RUNTIME,
        AF_RUNNER_MAX: "1",
        AF_SANDBOX_ENV: "PRIVATE_SENTINEL",
      });
      const boxes = createSandboxProvider(env, { PRIVATE_SENTINEL: "forbidden" });
      const execution = executionWorker(env, store, "owner", boxes, async () => null);
      const run = vi.fn(async () => "interrupted" as const);
      const worker = new Worker({
        store,
        workerId: "owner",
        run,
        execution,
        concurrency: 1,
        leaseMs: 30000,
        pollMs: 100,
        maxAttempts: 2,
        log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
      });
      cleanup.push(
        () => execution.close(),
        () => worker.stop(),
      );
      await queue(
        'test -e ready && test ! -d /sys/class/net/eth0 && test ! -S /var/run/docker.sock && test -z "$PRIVATE_SENTINEL$DATABASE_URL$AF_RUNNER_TOKEN" && test -z "$(git remote)" && cat src/auth.js && echo modified >src/auth.js && touch dirty && node --test fail.test.cjs',
      );
      await writeFile(join(git.path, "src/auth.js"), "new");
      execFileSync("git", ["commit", "-am", "advance"], { cwd: git.path });
      await worker.start();
      async function done(n: number) {
        await vi.waitFor(async () => expect(await results()).toHaveLength(n), {
          timeout: 35000,
          interval: 150,
        });
        return (await results()).at(-1)!;
      }
      const cold = await done(1);
      expect(cold).toMatchObject({ exitCode: 1, warm: false, actualSha: git.head });
      expect(cold.stdout).toContain("original");
      expect(cold.stdout).toContain("42");
      await queue("test ! -e ../dirty && cat auth.js; echo diagnostics >&2", { cwd: "src" });
      expect(await done(2)).toMatchObject({
        warm: true,
        exitCode: 0,
        stdout: "original\n",
        stderr: "diagnostics\n",
      });
      const [seed] = await boxes.list!();
      expect(seed).toBeDefined();
      await boxes.remove!(seed!.id);
      await queue("cat src/auth.js");
      expect(await done(3)).toMatchObject({ exitCode: 0, stdout: "original\n", warm: false });
      await store.updateTask(task.id, { status: "completed" });
      const other = await store.upsertUser({
        email: "second@example.com",
        displayName: "Second",
        isAdmin: true,
        scmLogins: {},
      });
      const second = await store.createTask({
        repo,
        prompt: "second chat",
        title: "second",
        requesterId: other.id,
        options: { workflow: "conversation" },
      });
      await queue("node -v", {}, second);
      await vi.waitFor(
        async () =>
          expect((await store.executionContext(second.id, 1)).receipts).toMatchObject([
            { result: { warm: false, exitCode: 0 } },
          ]),
        { timeout: 20000, interval: 150 },
      );
      await store.updateTask(second.id, { status: "completed" });
      // At maxWarm=1 the second chat evicted the first. Clearing the
      // second user's retained preparation cannot disturb the first chat.
      expect(await boxes.list!()).toMatchObject([{ labels: { "agent-factory.task": second.id } }]);
      await execution.close();
      expect(await boxes.list!()).toHaveLength(0);
      await store.postMessage(task.id, "continue");
      await queue("echo started; sleep 60");
      await vi.waitFor(
        async () =>
          expect(
            (await store.listEvents(task.id, 0, 200)).some((e) => e.payload.text === "started\n"),
          ).toBe(true),
        { timeout: 15000 },
      );
      await store.requestCancel(task.id);
      expect(await done(4)).toMatchObject({ failure: "cancelled" });
      expect((await store.getTask(task.id))?.status).toBe("cancelled");
      await store.postMessage(task.id, "try again");
      await queue("sleep 20", { timeoutSeconds: 1 });
      expect(await done(5)).toMatchObject({ failure: "timeout" });
      await pool.query("UPDATE repos SET setup='[\"exit 1\"]'");
      await queue();
      expect(await done(6)).toMatchObject({ failure: "setup", setupFailure: { reason: "failed" } });
      env.AF_VERIFY_TIMEOUT_SECONDS = 1;
      await pool.query("UPDATE repos SET setup=$1", [
        JSON.stringify(["echo password=planted-in-setup; sleep 45"]),
      ]);
      await queue("echo never-launched");
      expect(await done(7)).toMatchObject({
        failure: "setup",
        setupFailure: { reason: "timeout" },
        durationMs: null,
        exitCode: null,
        stdout: "",
        stderr: "",
      });
      expect(JSON.stringify(await store.listEvents(task.id, 0, 300))).not.toContain(
        "planted-in-setup",
      );
      expect(run).not.toHaveBeenCalled();
      expect(await boxes.list!()).toHaveLength(0);
    },
    100000,
  );
});

import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient, listAllEvents, conversationEventSchema } from "@af/client/browser";
import { conversationLimits, loadEnv, type DraftAction, type ExecutionUpdate } from "@af/core";
import { createGitFixture, ScriptedModel, promptOf } from "@af/core/testing";
import { syncCatalog, migrate } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

it.skipIf(!hasTestDatabase)(
  "fences private editing through Pi, recovery, history, branch movement and revocation",
  async () => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const fixture = await createGitFixture({ "auth.ts": "export const valid = false;\n" });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const repositories = conversationRepositories(store, env);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
    });
    let stop: (() => Promise<void>) | undefined;
    const requestId = () => crypto.randomUUID();
    try {
      await syncCatalog(
        pool,
        {
          version: 1,
          defaults: { scmProvider: "git" },
          users: ["one", "two"].map((name) => ({
            name,
            email: name + "@example.com",
            admin: name === "two",
            scm: {},
          })),
          tlas: [
            {
              key: "DEV",
              name: "Dev",
              description: "",
              members: ["one@example.com", "two@example.com"],
              submission: "any-user",
              repos: [
                {
                  name: "sample",
                  slug: fixture.path,
                  aliases: [],
                  description: "",
                  readOnly: false,
                },
              ],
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
        return createClient({ token, baseUrl });
      }
      const owner = await client("one"),
        other = await client("two");
      expect((await owner.catalog()).editingAvailable).toBe(true);
      let edit = { action: "replace", path: "auth.ts", old_text: "valid", new_text: "isValid" };
      const check = {
        tool: "run_command",
        input: { command: "node --test", cwd: ".", timeoutSeconds: 10 },
      };
      const read = { tool: "read_file", input: { path: "auth.ts", startLine: 1, endLine: 1 } };
      const models = new ScriptedModel((_, r) => {
        const prompt = promptOf(r);
        if (r.system.startsWith("Classify user intent") && prompt.endsWith("Fix"))
          return [
            [{ text: "EDIT" }],
            [read, { tool: "read_diff", input: { turn: null, path: null, offset: 0 } }],
            [check],
            ...Array.from({ length: conversationLimits.afterEdit - 24 }, () => [read]),
            [{ text: "Tests passed" }],
          ];
        if (r.system.startsWith("Classify user intent"))
          return [
            [{ text: prompt.includes("Would") ? "DENY" : "EDIT" }],
            [{ text: "Answer at auth.ts:1" }],
          ];
        if (prompt.endsWith("Inspect"))
          return [
            [read, { tool: "read_diff", input: { turn: 2, path: null, offset: 0 } }],
            [{ text: "Inspect auth.ts:1" }],
          ];
        if (prompt.endsWith("Check"))
          return [[check], [{ ...check, tool: "compare_base" }], [{ text: "Observed failure" }]];
        if (prompt.endsWith("Where")) return [[read], [{ text: "Look at auth.ts:1" }]];
        // Exercise a late edit after twenty rounds of inspection, then verify the new draft.
        const inspection = prompt.endsWith("Message\nFix")
          ? Array.from({ length: 20 }, () => [read])
          : [];
        return [
          ...inspection,
          [{ tool: "edit_files", input: { edits: [edit] } }],
          [{ text: "No edit." }],
        ];
      });
      const warn = vi.fn();
      const start = () => startConversations(store, models, env, warn, { repositories });
      const id = (
        await owner.createConversation({
          prompt: "Where",
          repo: "sample",
          baseBranch: "main",
          requestId: requestId(),
        })
      ).id;
      await pool.query(
        "DROP TABLE draft_actions,private_drafts; DELETE FROM schema_migrations WHERE version IN ('0024_private_drafts','0058_draft_per_repository')",
      );
      expect(await migrate(pool)).toEqual(["0024_private_drafts", "0058_draft_per_repository"]);
      const wait = async (status = "completed") =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toEqual(status), {
          timeout: 6000,
        });
      const send = (text: string) => owner.sendMessage(id, { text, requestId: requestId() });
      const view = async () => owner.taskChanges(id);
      const events = () => listAllEvents(owner, id);
      const claim = async () => {
        const worker = requestId();
        const work = await vi.waitFor(
          async () => {
            const c = (await store.claimWork(worker, 30000, { max: 1, perUser: 1 }))?.execution;
            if (!c) throw Error("Waiting for private operation");
            return c;
          },
          { timeout: 5000 },
        );
        const update = (change: ExecutionUpdate) =>
          store.executionUpdate(id, worker, work.lease, change);
        for (const phase of ["checkout", "setup"] as const)
          expect(await update({ phase })).toBe("ok");
        expect(await update({ phase: "running", actualSha: fixture.head })).toBe("ok");
        const finish = (captured = work.proposal?.digest, exitCode = work.edit ? 0 : 1) =>
          update({
            phase: "finish",
            captured,
            result: {
              durationMs: 1,
              exitCode,
              truncated: false,
              warm: false,
              actualSha: fixture.head,
              timing: {},
              stdout: "",
              stderr: "",
            },
          });
        return { work, finish, update };
      };
      stop = await start();
      await wait();
      expect((await view()).draft).toBeUndefined();
      expect((await events()).some((e) => e.type === "execution")).toBe(false);
      const body = { text: "Implement", requestId: requestId() };
      await Promise.all([owner.sendMessage(id, body), owner.sendMessage(id, body)]);
      const first = await claim();
      expect(first.work.proposal?.files[0]?.after).toContain("isValid");
      expect(await first.finish("bad")).toBe("lost");
      await stop();
      expect(await first.finish()).toBe("ok");
      expect(await first.finish()).toBe("lost");
      expect((await view()).draft?.current).toBeNull();
      stop = await start();
      await wait();
      const one = (await view()).draft!.current!;
      const files = { taskId: id, version: 0, source: 0 };
      expect(await owner.repositoryFiles(files)).toEqual({ paths: ["auth.ts"], truncated: false });
      await expect(other.repositoryFiles(files)).rejects.toMatchObject({ status: 404 });
      expect(one.id).toBe(first.work.proposal!.id);
      const firstEvents = await events();
      const cursor = firstEvents.find(
        (e) => e.type === "draft" && e.payload.phase === "checkpoint",
      )!.seq;
      const replay: typeof firstEvents = [];
      for await (const event of owner.streamEvents(id, {
        after: cursor,
        signal: AbortSignal.timeout(5000),
      })) {
        replay.push(event);
        if (event.type === "task.completed") break;
      }
      expect(replay).toEqual(
        firstEvents.filter((e) => e.seq > cursor && e.seq <= replay.at(-1)!.seq),
      );
      expect(replay.some((e) => e.type === "draft" && e.payload.phase === "saved")).toBe(true);
      expect(JSON.stringify(replay.filter((e) => e.type === "draft"))).not.toContain("isValid");
      expect(
        (await events()).filter((e) => e.type === "draft" && e.payload.phase === "saved"),
      ).toHaveLength(1);
      await send("Inspect");
      await wait();
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain("isValid");
      const answer = (await events()).findLast((e) => e.type === "task.completed")!;
      expect(answer.payload.citations).toMatchObject([{ path: "auth.ts", draftRevision: one.id }]);
      expect((await owner.taskSource(id, answer.seq, 0)).lines.join("\n")).toContain("isValid");
      await send("Would you change it?");
      await wait();
      expect(
        (await events()).filter((e) => e.type === "execution" && e.payload.phase === "requested"),
      ).toHaveLength(1);
      await send("Check");
      const verification = await claim();
      expect(verification.work.draft?.id).toBe(one.id);
      await verification.finish();
      const baseline = await claim();
      expect(baseline.work.baseline).toBe(true);
      expect(baseline.work.draft).toBeUndefined();
      expect(baseline.work.operation).toEqual(verification.work.operation);
      await baseline.finish();
      await wait();
      expect((await view()).draft!.checks).toMatchObject([
        { current: false, baseline: true, revision: null, digest: null },
        { current: true, revision: one.id, result: { exitCode: 1 } },
      ]);
      edit = { ...edit, old_text: "false", new_text: "true" };
      const beforeFix = models.requests.length;
      await send("Fix");
      const second = await claim();
      expect(models.requests.length - beforeFix).toBe(22); // twenty-one steps and the intent check
      await second.finish();
      const recheck = await claim();
      expect(models.requests.at(-1)!.tools).toContainEqual({ name: "run_command" });
      expect(recheck.work.operation).toEqual(check.input);
      expect(recheck.work.draft?.id).toBe(second.work.proposal!.id);
      const checking = await view();
      expect(checking.draft?.allChanges?.[0]?.diff).toContain("+export const isValid = true");
      expect(checking.draft?.current?.id).toBe(one.id);
      expect(checking.draft?.partial).toBeNull();
      await recheck.finish(undefined, 0);
      await wait();
      // The same turn budget survives both handoffs, including the final tool-free reply.
      expect(models.requests.at(-2)!.tools).toContainEqual({ name: "run_command" });
      expect(models.requests.at(-1)!.tools).toEqual([]);
      const completed = (await events()).findLast((e) => e.type === "task.completed")!;
      const parsed = conversationEventSchema.parse(completed);
      expect(parsed.payload).toMatchObject({ summary: "Tests passed" });
      if (parsed.type !== "task.completed") throw Error("Missing completed event");
      expect(parsed.payload.timing?.modelMs).toHaveLength(conversationLimits.afterEdit + 1);
      const two = (await view()).draft!;
      expect(two.checks[0]).toMatchObject({
        revision: two.current!.id,
        current: true,
        result: { exitCode: 0 },
      });
      expect(two.current?.parent).toEqual(one.id);
      expect(two.checks[1]?.current).toBe(false);
      expect(two.latest[0]?.diff).toContain("-export const isValid = false");
      expect((await view()).files[0]?.diff).toContain("-export const valid = false");
      edit = { ...edit, old_text: "isValid", new_text: "validate" };
      async function interrupt() {
        await send("Rename");
        const run = await claim();
        await stop!();
        await run.finish();
        await owner.cancel(id);
        await wait("cancelled");
        const data = (await view()).draft!;
        expect(data.partial?.files[0]?.diff).toContain("validate");
        // Current changes compare the interrupted work with the base, not the last saved edit.
        expect(data.allChanges?.[0]?.diff).toContain("-export const valid = false");
        expect(data.allChanges?.[0]?.diff).toContain("+export const validate = true");
        expect(data.current?.id).toBe(two.current?.id);
        stop = await start();
        return data.partial!.revision.id;
      }
      const key = (
        action: DraftAction["action"],
        expectedRevision: string | null,
        expectedPartial: string | null = null,
      ): DraftAction => ({ action, expectedRevision, expectedPartial, requestId: requestId() });
      const drop = key("drop", two.current!.id, await interrupt());
      await expect(other.taskChanges(id)).rejects.toMatchObject({ status: 404 });
      await expect(other.draftAction(id, drop)).rejects.toMatchObject({ status: 404 });
      await expect(other.listEvents(id)).rejects.toMatchObject({ status: 404 });
      await expect(other.streamEvents(id)[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        other.sendMessage(id, { text: "Implement", requestId: requestId() }),
      ).rejects.toMatchObject({ status: 404 });
      expect((await owner.draftAction(id, drop)).draft?.partial).toBeNull();
      const resume = key("resume", two.current!.id, await interrupt());
      const recovered = await owner.draftAction(id, resume);
      expect(recovered.files[0]?.diff).toContain("validate");
      expect((await owner.draftAction(id, resume)).draft?.history).toHaveLength(3);
      await expect(owner.draftAction(id, { ...resume, action: "drop" })).rejects.toMatchObject({
        status: 409,
      });
      await expect(owner.draftAction(id, key("discard", two.current!.id))).rejects.toMatchObject({
        status: 409,
      });
      const undo = await owner.draftAction(id, key("undo", recovered.draft!.current!.id));
      expect(undo.files).toEqual(
        (await store.taskDraft(id, first.work.requesterId, fixture.head)).files,
      );
      expect(undo.files[0]?.diff).toContain("isValid = true");
      const restore = await owner.draftAction(id, {
        ...key("restore", undo.draft!.current!.id),
        target: one.id,
      });
      expect(restore.files[0]?.diff).toContain("isValid = false");
      expect(restore.draft?.checks[1]?.current).toBe(false);
      const before = (await events()).length;
      expect(
        (await owner.draftAction(id, key("discard", restore.draft!.current!.id))).files,
      ).toEqual([]);
      expect((await events()).length).toBeGreaterThan(before);
      edit = { ...edit, old_text: "valid" };
      await send("Rename");
      const revoked = await claim();
      await pool.query("UPDATE repos SET active=false");
      expect(await revoked.update({ phase: "heartbeat" })).toBe("access");
      await revoked.finish();
      await pool.query("UPDATE repos SET active=true,read_only=true");
      expect((await owner.catalog()).tlas[0]?.repos[0]?.readOnly).toBe(true);
      await wait();
      expect((await view()).files).toEqual([]);
      // Without push access the draft can still be worked on, and not be published.
      expect((await view()).draft).toMatchObject({ editable: true, readOnly: true });
      expect((await view()).draft).not.toHaveProperty("publishable");
      const preserved = await owner.draftAction(id, {
        ...key("restore", (await view()).draft!.current!.id),
        target: one.id,
      });
      await pool.query("UPDATE repos SET read_only=false");
      edit = { ...edit, old_text: "isValid" };
      await writeFile(join(fixture.path, "auth.ts"), "new");
      execFileSync("git", ["commit", "-am", "advance"], { cwd: fixture.path });
      await send("Rename");
      await (await claim()).finish();
      await wait();
      // A private draft stays on the commit it was made on, wherever the branch goes.
      const moved = await view();
      expect(moved.draft!.headSha).not.toBe(fixture.head);
      expect(moved.draft!.base.sha).toBe(fixture.head);
      expect(moved.draft!.partial).toBeNull();
      expect(moved.draft!.current?.parent).toBe(preserved.draft!.current?.id);
      expect(moved.files[0]?.diff).toContain("+export const validate = false");
      const saved = (await events()).findLast((e) => e.type === "draft")!;
      expect(conversationEventSchema.parse(saved).payload).toMatchObject({ phase: "saved" });
      await pool.query("UPDATE repos SET active=false");
      await expect(view()).rejects.toMatchObject({ status: 403 });
      await owner.deleteTask(id);
      expect((await pool.query("SELECT * FROM private_drafts")).rowCount).toBe(0);
    } finally {
      await stop?.();
      await app.close();
      await db.cleanup();
      await fixture.cleanup();
    }
  },
  40000,
);

import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient, listAllEvents, conversationEventSchema } from "@af/client/browser";
import { CHAT_LABEL, TASK_LABEL, loadEnv, type ExecutionUpdate } from "@af/core";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

it.skipIf(!hasTestDatabase)(
  "parks a Pi call at capacity, survives restart, streams nonzero evidence and continues the same private turn",
  async () => {
    const db = await createTestDatabase();
    const { pool, store } = db;
    const fixture = await createGitFixture({ "auth.ts": "export const valid = false;" });
    let taskId = "";
    const remove = vi.fn(async () => true);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: [] },
      maxActiveTasks: 1,
      sandboxes: {
        runtime: "podman",
        provider: {
          remove,
          list: async () => [
            {
              id: "seed",
              image: "node",
              labels: { [CHAT_LABEL]: "true", [TASK_LABEL]: taskId },
              status: "running",
              createdAt: null,
              cpuPercent: null,
              memUsedMb: null,
              memLimitMb: null,
            },
          ],
        },
      },
    });
    let stop: (() => Promise<void>) | undefined;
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
                  readOnly: true,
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
      expect((await owner.catalog()).executionAvailable).toBe(true);
      const env = loadEnv({
        AF_PROFILE: "local",
        AF_CHAT_SHELL: "false",
        AF_CONVERSATION_MAX: "1",
        AF_GITLAB_ENABLED: "false",
        AF_GITHUB_ENABLED: "false",
      });
      const run = {
        tool: "run_command",
        input: { command: "node --test", cwd: ".", timeoutSeconds: 10 },
      };
      const models = new ScriptedModel((_, turn) => {
        if (turn === 9) return [[run], [{ text: "Tests did not run." }]];
        if (turn === 6)
          return [
            [run],
            [{ ...run, input: { ...run.input, command: "node --version" } }],
            [{ text: "Both diagnostics completed." }],
          ];
        if (turn === 4) return [[run, run], [run], [{ text: "One test failed at auth.ts:1." }]];
        if (turn === 2) return [[run], [{ text: "One test failed at auth.ts:1." }]];
        return [[{ text: "See auth.ts:1." }]];
      });
      const warn = vi.fn();
      const start = () =>
        startConversations(store, models, env, warn, conversationRepositories(store, env));
      stop = await start();
      const create = (prompt: string) =>
        owner.createConversation({
          prompt,
          repo: "sample",
          baseBranch: "main",
          requestId: crypto.randomUUID(),
        });

      const chat = await create("Where is auth?");
      taskId = chat.id;
      async function wait(id: string, state: string) {
        await vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe(state), {
          timeout: 8000,
        });
      }
      await wait(chat.id, "completed");
      // Upgrade a chat that was created by the repository-only service.
      expect(models.requests[0]?.tools.some((t) => t.name === "run_command")).toBe(false);
      await stop();
      env.AF_CHAT_SHELL = true;
      stop = await start();
      await writeFile(join(fixture.path, "auth.ts"), "changed");
      execFileSync("git", ["commit", "-am", "advance"], { cwd: fixture.path });
      const send = (text: string) =>
        owner.sendMessage(chat.id, { text, requestId: crypto.randomUUID() });
      const limits = { max: 1, perUser: 1 };
      await send("Run tests");
      const pending = () =>
        vi.waitFor(
          async () =>
            expect(
              (
                await pool.query(
                  "SELECT id FROM tasks WHERE id=$1 AND status='queued' AND execution_id IS NOT NULL",
                  [chat.id],
                )
              ).rows,
            ).toEqual([{ id: chat.id }]),
          { timeout: 5000 },
        );
      await pending();
      expect((await other.listSandboxes()).sandboxes).toEqual([]);
      await expect(other.removeSandbox("seed")).rejects.toMatchObject({ status: 404 });
      await expect(other.taskChanges(chat.id)).rejects.toMatchObject({ status: 404 });
      expect(remove).not.toHaveBeenCalled();
      expect((await store.queueSnapshot(1)).queued).toEqual([]);
      expect(await store.claimWork("full", 30000, { ...limits, max: 0 })).toBeNull();
      // A process without boxes leaves the command for one that has them.
      expect(await store.claimWork("bare", 30000, { ...limits, commands: false })).toBeNull();
      const question = await create("What command would I run?");
      await wait(question.id, "completed");
      expect((await listAllEvents(owner, question.id)).some((e) => e.type === "execution")).toBe(
        false,
      );
      await expect(other.cancel(chat.id)).rejects.toMatchObject({ status: 404 });
      await expect(other.sendMessage(chat.id, { text: "run tests" })).rejects.toMatchObject({
        status: 404,
      });
      await owner.cancel(chat.id);
      await wait(chat.id, "cancelled");
      await send("Run again");
      await pending();
      await stop();
      stop = undefined;

      const claim = (await store.claimWork("runner", 30000, limits))!.execution!;
      expect(claim.revision.sha).toEqual(fixture.head);
      const update = (u: ExecutionUpdate) =>
        store.executionUpdate(chat.id, "runner", claim.lease, u);
      await update({ phase: "checkout" });
      await update({ phase: "setup" });
      await update({ phase: "running", actualSha: fixture.head });
      await update({
        phase: "output",
        stream: "stderr",
        text: "expected true, received false",
        batch: 1,
      });
      await expect(
        other.streamEvents(chat.id)[Symbol.asyncIterator]().next(),
      ).rejects.toMatchObject({ status: 404 });
      await expect(other.listEvents(chat.id)).rejects.toMatchObject({ status: 404 });
      const seen = await listAllEvents(owner, chat.id);
      const request = seen.findLast(
        (e) => e.type === "execution" && e.payload.phase === "requested",
      )!;
      expect(request.payload.headSha).not.toBe(fixture.head);
      expect(request.payload.revision).toMatchObject({ sha: fixture.head });
      const result = {
        exitCode: 1,
        actualSha: fixture.head,
        stdout: "",
        stderr: "expected true, received false",
        durationMs: 12,
        truncated: false,
        warm: false,
        timing: {},
      };
      await update({ phase: "finish", result });
      stop = await start();
      for await (const e of owner.streamEvents(chat.id, {
        after: seen.at(-1)!.seq,
        signal: AbortSignal.timeout(8000),
      })) {
        seen.push(e);
        if (e.type === "task.completed") break;
      }
      expect(await listAllEvents(owner, chat.id)).toEqual(seen);
      for (const e of seen.filter((e) => e.type === "execution"))
        expect(conversationEventSchema.parse(e).payload.messageId).toMatch(/^answer-[23]$/);
      expect(seen.at(-1)?.payload.summary).toContain("One test failed");
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain(request.payload.headSha);
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain(
        "expected true, received false",
      );
      await send("Explain that failure");
      await wait(chat.id, "completed");
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain(
        "expected true, received false",
      );
      expect((await store.queueSnapshot(5)).queued).toEqual([]);
      await send("Run two diagnostics");
      await pending();
      for (const command of ["node --test", "node --version"]) {
        const claim = (await store.claimWork("runner", 30000, limits))!.execution!;
        expect(claim.operation.command).toBe(command);
        const update = (u: ExecutionUpdate) =>
          store.executionUpdate(chat.id, "runner", claim.lease, u);
        await update({ phase: "reused" });
        await update({ phase: "running", actualSha: fixture.head });
        if (command === "node --version") {
          const later = {
            text: "What version did it find?",
            queue: true,
            requestId: crypto.randomUUID(),
          };
          await Promise.all([owner.sendMessage(chat.id, later), owner.sendMessage(chat.id, later)]);
          await send("Keep the answer short");
          await owner.sendMessage(chat.id, {
            text: "Explain the major version.",
            queue: true,
            requestId: crypto.randomUUID(),
          });
        }
        await update({
          phase: "finish",
          result: { ...result, warm: true, exitCode: 0, stderr: "", stdout: "v24.0.0" },
        });
        if (command === "node --test") await pending();
      }
      await wait(chat.id, "completed");
      const history = await listAllEvents(owner, chat.id);
      expect(
        history.filter(
          (e) =>
            e.type === "user.message" &&
            e.payload.text === "What version did it find?\n\nExplain the major version.",
        ),
      ).toHaveLength(1);
      expect(
        history.filter(
          (e) => e.type === "execution" && e.payload.phase === "requested" && e.payload.turn === 5,
        ),
      ).toHaveLength(2);
      expect(history.at(-1)?.payload.turn).toBe(6);
      const steered = JSON.stringify(models.requests.at(-2)?.messages);
      expect(steered).toContain("Keep the answer short");
      expect(steered).not.toContain("What version did it find?");
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain(
        "Explain the major version.",
      );
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain("v24.0.0");

      await send("Run tests again");
      await pending();
      const resumed = (await store.claimWork("runner", 30000, limits))!.execution!;
      const next = (change: ExecutionUpdate) =>
        store.executionUpdate(chat.id, "runner", resumed.lease, change);
      await next({ phase: "checkout" });
      await next({ phase: "setup", progress: { step: 1, total: 2, timeoutMs: 90000 } });
      const before = await listAllEvents(owner, chat.id);
      expect(before.at(-1)?.payload.progress).toEqual({ step: 1, total: 2, timeoutMs: 90000 });
      await next({ phase: "setup", progress: { step: 2, total: 2, timeoutMs: 90000 } });
      await next({
        phase: "finish",
        result: {
          ...result,
          failure: "setup",
          setupFailure: { reason: "metadata", dependency: "vitest" },
          stdout: "/private/package password=secret-marker",
          stderr: "raw secret-marker",
          timing: { setupMs: 522 },
        },
      });
      const after = [];
      for await (const event of owner.streamEvents(chat.id, {
        after: before.at(-1)!.seq,
        signal: AbortSignal.timeout(8000),
      })) {
        after.push(event);
        if (event.type === "task.completed") break;
      }
      expect(after[0]?.payload.progress).toMatchObject({ step: 2 });
      expect(after.find((e) => e.payload.phase === "failed")?.payload.result).toMatchObject({
        exitCode: null,
        durationMs: null,
        timing: { setupMs: 522 },
      });
      expect(await listAllEvents(owner, chat.id)).toEqual([...before, ...after]);
      const evidence = JSON.stringify(models.requests.at(-1)?.messages);
      expect(evidence).toContain(
        "Tests did not run. Dependencies for vitest could not be installed",
      );
      expect(JSON.stringify([after, evidence, warn.mock.calls])).not.toContain("secret-marker");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await stop?.();
      await app.close();
      await fixture.cleanup();
      await db.cleanup();
    }
  },
  30000,
);

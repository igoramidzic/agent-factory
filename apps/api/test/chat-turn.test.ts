import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import {
  createClient,
  listAllEvents,
  conversationEventSchema,
  type ChatTurn,
} from "@af/client/browser";
import { loadEnv, implementationPlanSchema, type ExecutionUpdate } from "@af/core";
import { createGitFixture, ScriptedModel, promptOf } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";

function screenshot(size = 1) {
  const chunk = (kind: string, content: Buffer) => {
    const result = Buffer.alloc(12 + content.length);
    result.writeUInt32BE(content.length);
    result.write(kind, 4);
    content.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), 8 + content.length);
    return result;
  };
  const header = Buffer.from("00000001000000010802000000", "hex");
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  const pixels = randomBytes((size * 3 + 1) * size);
  for (let row = 0; row < size; row++) pixels[row * (size * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

it.skipIf(!hasTestDatabase)(
  "keeps Ask and revised plans read-only at capacity, then implements only the selected version",
  async () => {
    const db = await createTestDatabase();
    const { store, pool } = db;
    const fixture = await createGitFixture({
      "auth.ts": "export const valid = false;\n",
      "AGENTS.md": "Use the local test suite.",
    });
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const repositories = conversationRepositories(store, env);
    const model = "anthropic:claude-opus-5-5";
    const app = await buildApp({
      taskModels: { available: [model, "unknown"], default: model },
      store,
      auth: createTokenAuth(store),
      chat: { shell: true, unisolated: false, web: true, autoPublish: true, publishes: [] },
      privateRepositories: repositories,
      storeDraft: store.taskDraft.bind(store),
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
                  setup: ["touch SETUP_RAN"],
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
      expect(await owner.catalog()).toMatchObject({ chatModes: true, imageModels: [model] });
      const box = await owner.createTask({ repo: "sample", prompt: "busy" });
      // Simulate an outstanding task from the previous release.
      await pool.query("UPDATE tasks SET options=options-'workflow' WHERE id=$1", [box.id]);
      expect((await store.claimNextTask("only-box", 120000))?.id).toBe(box.id);
      const warn = vi.fn();
      let version = 0;
      const models = new ScriptedModel((_, __, r) => {
        if (r.system.startsWith("Classify user intent"))
          return [[{ text: "EDIT" }], [{ text: "Updated auth.ts." }]];
        if (r.tools.some((t) => t.name === "submit_plan"))
          return [
            [
              {
                tool: "submit_plan",
                input: {
                  changes: ["Apply strategy " + ++version],
                  files: ["auth.ts"],
                  tradeoffs: ["Requires updating callers."],
                  questions: ["Keep aliases?"],
                  tests: ["Run node --test."],
                },
              },
            ],
          ];
        if (r.tools.some((t) => t.name === "edit_files"))
          return [
            [
              {
                tool: "edit_files",
                input: {
                  edits: [
                    { action: "replace", path: "auth.ts", old_text: "valid", new_text: "isValid" },
                  ],
                },
              },
            ],
          ];
        return [
          [{ text: r.tools.length ? "A read-only response." : "Long conversation summary." }],
        ];
      });
      const start = () => startConversations(store, models, env, warn, repositories);
      const png = screenshot();
      const request = {
        repo: "sample",
        baseBranch: "main",
        model,
        requestId: requestId(),
        prompt: "Run a shell and edit this code",
        turn: {
          intent: "ask",
          attachment: { kind: "source", path: "auth.ts", startLine: 1, endLine: 1 },
        } as const,
      };
      const image = { kind: "screenshot", png, reviewed: true } as const;
      const file = { kind: "text", name: ".env.example", text: "password=example-only" } as const;
      const pdf = {
        kind: "text",
        name: "report.pdf",
        text: "Quarterly report",
        firstPagePng: screenshot(40),
      } as const;
      // Over the default HTTP body and model text limits, within the image budget.
      const photo = { kind: "image", name: "diagram.png", png: screenshot(540) } as const;
      const files: ChatTurn = {
        intent: "ask",
        attachment: { kind: "files", files: [file, photo] },
      };
      await expect(
        owner.createConversation({
          ...request,
          model: "unknown",
          turn: { intent: "ask", attachment: image },
        }),
      ).rejects.toMatchObject({ status: 422 });
      await expect(owner.createTask(request)).rejects.toMatchObject({ status: 400 });
      const { id, chat } = await owner.createConversation(request);
      expect(chat).toMatchObject({
        intent: "ask",
        ref: "main",
        execute: true,
        edit: true,
        images: true,
      });
      expect((await owner.createConversation(request)).id).toBe(id);
      await expect(
        owner.createConversation({ ...request, turn: { intent: "plan" } }),
      ).rejects.toMatchObject({ status: 409 });
      const send = (text: string, turn: ChatTurn, key = requestId()) =>
        owner.sendMessage(id, { text, turn, requestId: key });
      const events = () => listAllEvents(owner, id);
      const wait = async () =>
        vi.waitFor(async () => expect((await owner.getTask(id)).status).toBe("completed"), {
          timeout: 9000,
        });
      const plan = async () =>
        implementationPlanSchema.parse(
          (await events()).findLast((e) => e.type === "task.completed")?.payload.implementationPlan,
        );
      await expect(other.getTask(id)).rejects.toMatchObject({ status: 404 });
      await expect(
        other.sendMessage(id, { text: "Read", turn: files, requestId: requestId() }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(send("Attach while running", files)).rejects.toMatchObject({ status: 409 });
      await expect(send("Escalate", { intent: "edit" })).rejects.toMatchObject({ status: 409 });
      await send("Just explain", { intent: "ask" });
      stop = await start();
      await wait();
      expect(promptOf(models.requests[0]!)).toContain("export const valid");
      expect(promptOf(models.requests[0]!)).toContain("Just explain");
      await expect(
        owner.sendMessage(id, {
          requestId: requestId(),
          text: "What does the screenshot show?",
          turn: { intent: "ask", model: "unknown", attachment: image },
        }),
      ).rejects.toMatchObject({ status: 422 });
      expect((await owner.getTask(id)).model).toBe(model);
      for (const attachment of [
        { ...image, png: Buffer.alloc(100).toString("base64") },
        { kind: "excerpt", text: "hello\u001b" },
        { kind: "source", path: ".env.local", startLine: 1 },
        { kind: "source", path: "../auth.ts", startLine: 1, endLine: 1 },
      ] as const)
        await expect(send("Bad input", { intent: "ask", attachment })).rejects.toMatchObject({
          status: 422,
        });
      for (const invalid of [
        { ...file, name: ".." },
        { ...file, text: "hello\u0000" },
        { ...pdf, firstPagePng: Buffer.alloc(100).toString("base64") },
        { ...photo, png: Buffer.alloc(100).toString("base64") },
      ])
        await expect(
          send("Bad file", {
            intent: "ask",
            attachment: { kind: "files", files: [file, invalid] },
          }),
        ).rejects.toMatchObject({ status: 422 });
      await expect(
        owner.sendMessage(id, {
          requestId: requestId(),
          text: "Read",
          turn: { ...files, model: "unknown" },
        }),
      ).rejects.toMatchObject({ status: 422 });
      const error = "Trace-only sentinel. Access token: not confirmed.";
      const key = requestId();
      await send(
        "Propose an alternative",
        { intent: "plan", attachment: { kind: "excerpt", text: error } },
        key,
      );
      await wait();
      const first = await plan();
      expect(first).toMatchObject({ version: 1, turn: 2, sha: fixture.head });
      expect(promptOf(models.requests.at(-1)!)).toContain(error);
      await send(
        "Propose an alternative",
        { intent: "plan", attachment: { kind: "excerpt", text: error } },
        key,
      );
      await expect(send("Propose an alternative", { intent: "plan" }, key)).rejects.toMatchObject({
        status: 409,
      });
      await send("Revise it", { intent: "plan", attachment: image });
      await wait();
      expect((await plan()).version).toBe(2);
      expect(models.requests.at(-1)?.messages.at(-1)?.content).toContainEqual(
        expect.objectContaining({ type: "file", mediaType: "image/png" }),
      );
      await stop();
      await send("Take a different approach", {
        intent: "plan",
        attachment: { kind: "excerpt", text: error },
      });
      expect((await owner.cancel(id)).status).toBe("cancelled");
      expect((await store.getTask(id))?.state).not.toHaveProperty("attachment");
      // Force a cut through all old decisions, then rehydrate only from storage.
      await store.saveTranscript(
        id,
        "author",
        Array.from({ length: 20 }, (_, i) => ({
          role: i % 2 ? "assistant" : "user",
          content: "x".repeat(15000),
        })),
      );
      await send("Resume with the last approach", { intent: "plan" });
      stop = await start();
      await wait();
      const latest = await plan();
      expect(latest).toMatchObject({ version: 3, turn: 5, sha: fixture.head });
      expect(promptOf(models.requests.at(-1)!)).toContain("Apply strategy 2");
      expect(promptOf(models.requests.at(-1)!)).toContain("Keep aliases?");
      const compacted = JSON.stringify(await store.loadTranscript(id, "author"));
      expect(compacted).toContain("Long conversation summary.");
      expect(compacted.length).toBeLessThan(150000);
      const replay = await events();
      for (const event of replay.filter((e) => e.type === "task.completed"))
        conversationEventSchema.parse(event);
      expect(replay.filter((e) => e.type === "task.completed")).toHaveLength(4);
      expect(replay.some((e) => e.type === "task.log" && e.payload.compacting === true)).toBe(true);
      expect(replay.some((e) => e.type === "execution" || e.type === "draft")).toBe(false);
      expect(models.requests.flatMap((r) => r.tools.map((t) => t.name))).not.toContain(
        "edit_files",
      );
      expect(models.requests.flatMap((r) => r.tools.map((t) => t.name))).not.toContain(
        "run_command",
      );
      expect(await store.claimNextTask("second-box", 30000)).toBeNull();
      for (const hidden of [error, png]) {
        expect(JSON.stringify(replay)).not.toContain(hidden);
        expect(JSON.stringify((await store.getTask(id))?.state)).not.toContain(hidden);
        expect(JSON.stringify(await store.loadTranscript(id, "author"))).not.toContain(hidden);
      }
      await expect(
        send("Implement", { intent: "edit", approvedPlanId: first.id }),
      ).rejects.toMatchObject({ status: 409 });
      const approve = { intent: "edit", approvedPlanId: latest.id } as const;
      const approvalKey = requestId();
      await Promise.all([
        send("Implement plan 3", approve, approvalKey),
        send("Implement plan 3", approve, approvalKey),
      ]);
      const worker = requestId();
      const execution = await vi.waitFor(
        async () => {
          const work = (await store.claimWork(worker, 30000, { max: 2, perUser: 2 }))?.execution;
          if (!work) throw Error("Waiting for approved edit");
          return work;
        },
        { timeout: 6000 },
      );
      expect(execution.operation.command).toBe("Edit files");
      expect(execution.proposal?.files[0]?.after).toContain("isValid");
      expect(promptOf(models.requests.at(-1)!)).toBe("Implement plan 3");
      const update = (change: ExecutionUpdate) =>
        store.executionUpdate(id, worker, execution.lease, change);
      for (const phase of ["checkout", "setup"] as const)
        expect(await update({ phase })).toBe("ok");
      expect(await update({ phase: "running", actualSha: fixture.head })).toBe("ok");
      await stop();
      expect(
        await update({
          phase: "finish",
          captured: execution.proposal!.digest,
          result: {
            durationMs: 1,
            exitCode: 0,
            truncated: false,
            warm: false,
            actualSha: fixture.head,
            timing: {},
            stdout: "",
            stderr: "",
          },
        }),
      ).toBe("ok");
      stop = await start();
      await wait();
      const current = (await owner.taskChanges(id)).draft?.current;
      expect(current?.digest).toBe(execution.proposal!.digest);
      expect((await store.getTask(id))?.state).not.toHaveProperty("approvedPlanId");
      expect((await store.getTask(id))?.state).toMatchObject({
        implementationPlan: { selectedOnTurn: 6, version: 3 },
      });
      await expect(send("Implement again", approve)).rejects.toMatchObject({ status: 409 });
      await send("Plan the next step", { ...files, intent: "plan" });
      await wait();
      expect(promptOf(models.requests.at(-1)!)).toContain(file.text);
      expect(models.requests.at(-1)?.messages.at(-1)?.content).toContainEqual(
        expect.objectContaining({ type: "file", mediaType: "image/png" }),
      );
      const followUp = (await events()).findLast((e) => e.type === "user.message")!;
      expect(followUp.payload).toMatchObject({ fileCount: 2 });
      expect(await owner.messageFiles(id, followUp.seq)).toEqual([file, photo]);
      await expect(other.messageFiles(id, followUp.seq)).rejects.toMatchObject({ status: 404 });
      expect(await plan()).toMatchObject({
        version: 4,
        draftRevision: current!.id,
        digest: current!.digest,
      });
      expect(warn).not.toHaveBeenCalled();
      const openingTurn: ChatTurn = {
        intent: "ask",
        attachment: { kind: "files", files: [file, pdf] },
      };
      const opening = {
        prompt: "Compare both files",
        requestId: requestId(),
        model: "unknown",
        turn: openingTurn,
      };
      const created = await owner.createConversation(opening);
      expect((await owner.createConversation(opening)).id).toBe(created.id);
      await vi.waitFor(
        async () => expect((await owner.getTask(created.id)).status).toBe("completed"),
        { timeout: 6000 },
      );
      const log = await listAllEvents(owner, created.id);
      const openingEvent = log.find((e) => e.type === "task.created")!;
      expect(openingEvent.payload).toMatchObject({ fileCount: 2 });
      expect(await owner.messageFiles(created.id, openingEvent.seq)).toEqual([file, pdf]);
      const modelInput = JSON.stringify(models.requests.at(-1)!.messages);
      expect(modelInput).toContain(pdf.text);
      expect(modelInput).not.toContain(pdf.firstPagePng.slice(100, 200));
      expect(modelInput).not.toContain("firstPagePng");
      await expect(owner.messageFiles(id, openingEvent.seq)).rejects.toMatchObject({ status: 404 });
      await expect(owner.messageFiles(created.id, -1)).rejects.toMatchObject({ status: 400 });
      expect((await store.getTask(created.id))?.state).not.toHaveProperty("attachment");

      // Staging a file has no model or conversation side effects. Draft IDs
      // belong to their uploader and become single-use on a successful send.
      const before = models.requests.length;
      await expect(owner.uploadChatFile({ ...file, name: ".." })).rejects.toMatchObject({
        status: 422,
      });
      const { id: discarded } = await owner.uploadChatFile(file);
      await owner.discardChatUpload(discarded);
      const { id: a } = await owner.uploadChatFile(pdf);
      const { id: b } = await owner.uploadChatFile(file);
      expect(models.requests).toHaveLength(before);
      const staged = (...ids: string[]) =>
        ({ intent: "ask", attachment: { kind: "uploads", ids } }) as const;
      const uploadRequest = { ...opening, requestId: requestId(), turn: staged(b, a) };
      await expect(other.createConversation(uploadRequest)).rejects.toMatchObject({ status: 422 });
      await other.discardChatUpload(a);
      await expect(
        owner.createConversation({ ...uploadRequest, turn: staged(b, b) }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        owner.createConversation({ ...uploadRequest, turn: staged(b, discarded) }),
      ).rejects.toMatchObject({ status: 422 });
      const long = await owner.uploadChatFile({ ...file, text: "a".repeat(48000) });
      await expect(
        owner.createConversation({ ...uploadRequest, turn: staged(b, long.id) }),
      ).rejects.toMatchObject({ status: 422 });
      await owner.discardChatUpload(long.id);
      const started = await owner.createConversation(uploadRequest);
      expect((await owner.createConversation(uploadRequest)).id).toBe(started.id);
      await expect(
        owner.createConversation({ ...uploadRequest, requestId: requestId() }),
      ).rejects.toMatchObject({ status: 422 });
      await vi.waitFor(
        async () => expect((await owner.getTask(started.id)).status).toBe("completed"),
        { timeout: 6000 },
      );
      const firstEvent = (await listAllEvents(owner, started.id)).find(
        (e) => e.type === "task.created",
      )!;
      expect(await owner.messageFiles(started.id, firstEvent.seq)).toEqual([file, pdf]);
      expect(promptOf(models.requests.at(-1)!)).toContain(pdf.text);
      // Together these exceed even the inline HTTP body limit.
      const photos = Array.from({ length: 5 }, (_, i) => ({
        ...photo,
        name: "photo-" + i + ".png",
      }));
      const pictures = await Promise.all(photos.map((item) => owner.uploadChatFile(item)));
      const next = {
        requestId: requestId(),
        text: "Check this",
        turn: staged(...pictures.map((item) => item.id)),
      };
      await expect(owner.sendMessage(started.id, next)).rejects.toMatchObject({ status: 422 });
      const withVision = { ...next, turn: { ...next.turn, model } };
      await owner.sendMessage(started.id, withVision);
      await owner.sendMessage(started.id, withVision);
      const stagedEvents = await listAllEvents(owner, started.id);
      const sent = stagedEvents.filter((e) => e.type === "user.message");
      expect(sent).toHaveLength(1);
      expect(await owner.messageFiles(started.id, sent[0]!.seq)).toEqual(photos);
      expect((await pool.query("SELECT 1 FROM chat_uploads")).rows).toEqual([]);
      await vi.waitFor(
        async () => expect((await owner.getTask(started.id)).status).toBe("completed"),
        { timeout: 6000 },
      );
      const content = models.requests.at(-1)!.messages.at(-1)!.content;
      expect(Array.isArray(content) && content.filter((part) => part.type === "file")).toHaveLength(
        5,
      );
      const saved = JSON.stringify([
        stagedEvents,
        log,
        await store.loadTranscript(created.id, "author"),
        await events(),
      ]);
      for (const value of [
        a,
        b,
        ...pictures.map((item) => item.id),
        file.name,
        file.text,
        photo.name,
        photo.png.slice(100, 200),
        pdf.name,
        pdf.text,
        pdf.firstPagePng.slice(100, 200),
      ])
        expect(saved).not.toContain(value);
    } finally {
      await stop?.();
      await app.close();
      await db.cleanup();
      await fixture.cleanup();
    }
  },
  40000,
);

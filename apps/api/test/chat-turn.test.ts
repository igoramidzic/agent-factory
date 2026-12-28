import { randomBytes, randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import {
  conversationEventSchema,
  listAllEvents,
  type AgentFactoryClient,
} from "@af/client/browser";
import { loadEnv, type ChatTurn, type ExecutionUpdate } from "@af/core";
import { createGitFixture, promptOf, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";
import { signIn } from "./fixture";

/** A square of noise, so that it does not compress. */
function picture(size: number) {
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

type Turn = NonNullable<Parameters<AgentFactoryClient["sendMessage"]>[1]["turn"]>;

const model = "anthropic:claude-opus-5-5";
const note = { kind: "text", name: ".env.example", text: "password=example-only" } as const;
const pdf = {
  kind: "text",
  name: "report.pdf",
  text: "Quarterly report",
  firstPagePng: picture(40),
} as const;
// Over the default HTTP body and model text limits, within the image budget.
const photo = { kind: "image", name: "diagram.png", png: picture(540) } as const;
const ask = { intent: "ask" } as const;
const withFiles = (...files: (typeof note | typeof pdf | typeof photo)[]): ChatTurn => ({
  ...ask,
  attachment: { kind: "files", files },
});

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

type Script = ConstructorParameters<typeof ScriptedModel>[0];

/** A service with one repository, and two people who may both use it. */
async function setup({
  maxActiveTasks,
  script,
}: { maxActiveTasks?: number; script?: Script } = {}) {
  const db = await createTestDatabase();
  cleanup.push(() => db.cleanup());
  const { store, pool } = db;
  const fixture = await createGitFixture({ "auth.ts": "export const valid = false;\n" });
  cleanup.push(() => fixture.cleanup());
  const members = ["one@example.com", "two@example.com"];
  await syncCatalog(
    pool,
    {
      version: 1,
      defaults: { scmProvider: "git" },
      users: members.map((email) => ({ name: email, email, admin: false, scm: {} })),
      tlas: [
        {
          key: "DEV",
          name: "Dev",
          description: "",
          members,
          submission: "members",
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
  const env = loadEnv({
    AF_PROFILE: "local",
    AF_GITHUB_ENABLED: "false",
    AF_GITLAB_ENABLED: "false",
  });
  const repositories = conversationRepositories(store, env);
  const app = await buildApp({
    taskModels: { available: [model, "unknown"], default: model },
    maxActiveTasks,
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: [] },
    privateRepositories: repositories,
    storeDraft: store.taskDraft.bind(store),
  });
  cleanup.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const [owner, other] = await Promise.all(members.map((email) => signIn(store, baseUrl, email)));

  const answers: Script = (_, request) => {
    if (request.system.startsWith("Classify user intent"))
      return [[{ text: "EDIT" }], [{ text: "Updated auth.ts." }]];
    if (request.tools.some((tool) => tool.name === "edit_files"))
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
    return [[{ text: request.tools.length ? "It is off." : "Long conversation summary." }]];
  };
  const models = new ScriptedModel(script ?? answers);
  const start = async () => {
    const stop = await startConversations(store, models, env, vi.fn(), { repositories });
    cleanup.push(stop);
    return stop;
  };
  const request = {
    repo: "sample",
    baseBranch: "main",
    model,
    requestId: randomUUID(),
    prompt: "Run a shell and edit auth.ts",
    turn: ask,
  };
  return {
    pool,
    store,
    fixture,
    owner: owner!,
    other: other!,
    models,
    start,
    request,
    send: (id: string, text: string, turn: Turn, requestId: string = randomUUID()) =>
      owner!.sendMessage(id, { text, turn, requestId }),
    settled: (id: string) =>
      vi.waitFor(async () => expect((await owner!.getTask(id)).status).toBe("completed"), {
        timeout: 9000,
      }),
  };
}

describe.skipIf(!hasTestDatabase)("a chat turn", { timeout: 40_000 }, () => {
  it("answers a question with tools that only read, together with what was added meanwhile", async () => {
    const { owner, other, models, request, send, settled, start } = await setup();
    expect(await owner.catalog()).toMatchObject({ chatModes: true, imageModels: [model] });
    await expect(owner.createTask(request)).rejects.toMatchObject({ status: 400 });
    const { id, chat } = await owner.createConversation(request);
    expect(chat).toMatchObject({
      intent: "ask",
      ref: "main",
      execute: true,
      edit: true,
      images: true,
    });
    // The same request again is the same chat, and with other settings a mistake.
    expect((await owner.createConversation(request)).id).toBe(id);
    await expect(
      owner.createConversation({ ...request, turn: { intent: "edit" } }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(other.getTask(id)).rejects.toMatchObject({ status: 404 });
    await expect(
      other.sendMessage(id, { text: "Read", turn: ask, requestId: randomUUID() }),
    ).rejects.toMatchObject({ status: 404 });

    // A turn that has begun takes more words, but no files and no other kind of work.
    await expect(send(id, "Look at this", withFiles(note))).rejects.toMatchObject({ status: 409 });
    await expect(send(id, "Change it", { intent: "edit" })).rejects.toMatchObject({ status: 409 });
    await send(id, "Just explain", ask);
    await start();
    await settled(id);
    const prompt = promptOf(models.requests[0]!);
    expect(prompt).toContain("export const valid");
    expect(prompt).toContain("Just explain");
    const tools = models.requests.flatMap((r) => r.tools.map((tool) => tool.name));
    expect(tools).toContain("read_file");
    expect(tools).not.toContain("edit_files");
    expect(tools).not.toContain("run_command");
  });

  describe("sent another model or thinking while it works", () => {
    const read = [{ tool: "read_file", input: { path: "auth.ts" } }];
    const script: Script = (run) => (run === 1 ? [read] : [read, [{ text: "It is off." }]]);
    const stronger = { ...ask, model: "unknown", effort: "high" } as const;
    const used = ({ requests }: ScriptedModel) =>
      requests.map(({ model, reasoning }) => [model, reasoning]);
    /** Calls `act` as the turn is about to look for messages, `steps` steps in. */
    function onceIn(
      { store, models }: Awaited<ReturnType<typeof setup>>,
      steps: number,
      act: () => Promise<unknown>,
    ) {
      const list = store.listMessages.bind(store);
      let acted = false;
      vi.spyOn(store, "listMessages").mockImplementation(async (...input) => {
        if (models.requests.length === steps && !acted) {
          acted = true;
          await act();
        }
        return list(...input);
      });
    }
    const messages = async (owner: AgentFactoryClient, id: string) =>
      (await owner.listEvents(id)).events
        .filter(({ type }) => type === "user.message")
        .map(({ payload }) => payload);

    it("goes on with it in the same turn, and in those after", async () => {
      const chat = await setup({ script });
      const { owner, models, send, settled, start } = chat;
      const { id } = await owner.createConversation({ ...chat.request, effort: "low" });
      onceIn(chat, 1, async () => {
        const requestId = randomUUID();
        const sent = await send(id, "Look closer", stronger, requestId);
        expect(sent).toMatchObject({ status: "running", model: "unknown", effort: "high" });
        // Trying again says it once.
        await send(id, "Look closer", stronger, requestId);
      });
      await start();
      await settled(id);
      expect(used(models)).toEqual([
        [model, "low"],
        ["unknown", "high"],
        ["unknown", "high"],
      ]);
      expect(await owner.getTask(id)).toMatchObject({ turns: 1, model: "unknown", effort: "high" });
      expect(await messages(owner, id)).toMatchObject([
        {
          text: "Look closer",
          steer: true,
          previousModel: model,
          model: "unknown",
          previousEffort: "low",
          effort: "high",
        },
      ]);
      await send(id, "And now?", ask);
      await settled(id);
      expect(used(models).at(-1)).toEqual(["unknown", "high"]);
    });

    it("starts with it when it arrives before the first step", async () => {
      const chat = await setup();
      const { owner, models, send, settled, start } = chat;
      const { id } = await owner.createConversation(chat.request);
      // The turn has been claimed with the old settings by then.
      onceIn(chat, 0, () => send(id, "Think harder", { ...ask, effort: "high" }));
      await start();
      await settled(id);
      expect(used(models)).toEqual([[model, "high"]]);
    });

    it("takes the choice of a queued message that is sent at once", async () => {
      const chat = await setup({ script });
      const { owner, models, start } = chat;
      const { id } = await owner.createConversation(chat.request);
      await owner.sendMessage(id, {
        text: "Later",
        turn: stronger,
        requestId: randomUUID(),
        queue: true,
      });
      await owner.sendMessage(id, {
        text: "Last",
        turn: stronger,
        requestId: randomUUID(),
        queue: true,
      });
      expect(await owner.getTask(id)).toMatchObject({ model });
      const { seq } = (await owner.listEvents(id)).events.find((e) => e.type === "message.queued")!;
      onceIn(chat, 1, () => owner.actOnQueuedMessage(id, { seq, action: "steer" }));
      await start();
      await vi.waitFor(
        async () =>
          expect(await owner.getTask(id)).toMatchObject({ status: "completed", turns: 2 }),
        { timeout: 9000 },
      );
      expect(used(models).slice(0, 2)).toEqual([
        [model, "medium"],
        ["unknown", "high"],
      ]);
      const [now, last] = await messages(owner, id);
      expect(now).toMatchObject({ text: "Later", previousModel: model, model: "unknown" });
      // By then the chat had it already.
      expect(last).toMatchObject({ text: "Last", model: "unknown" });
      expect(last).not.toHaveProperty("previousModel");
    });

    it("waits when the reply is about images that the other model cannot see", async () => {
      const { owner, request, send } = await setup();
      const { id } = await owner.createConversation({ ...request, turn: withFiles(photo) });
      await expect(send(id, "Look closer", stronger)).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("Queue the message") as string,
      });
      expect(await owner.getTask(id)).toMatchObject({ model });
      await send(id, "Think harder", { ...ask, model, effort: "high" });
      expect(await owner.getTask(id)).toMatchObject({ model, effort: "high" });
    });
  });

  it("limits how many chats of one person are in progress", async () => {
    const { owner, other, request } = await setup({ maxActiveTasks: 1 });
    const { id } = await owner.createConversation(request);
    const another = () => owner.createConversation({ ...request, requestId: randomUUID() });
    await expect(another()).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining("Wait for one to finish or cancel one.") as string,
    });
    await other.createConversation({ ...request, requestId: randomUUID() });
    await owner.cancel(id);
    await another();
  });

  it("refuses files it cannot use, and images for a model that cannot see them", async () => {
    const { owner, request, send, settled, start } = await setup();
    await start();
    await expect(
      owner.createConversation({ ...request, model: "unknown", turn: withFiles(photo) }),
    ).rejects.toMatchObject({ status: 422 });
    const { id } = await owner.createConversation(request);
    await settled(id);
    await expect(send(id, "Read", { ...withFiles(photo), model: "unknown" })).rejects.toMatchObject(
      { status: 422 },
    );
    expect((await owner.getTask(id)).model).toBe(model);
    for (const invalid of [
      { ...note, name: ".." },
      { ...note, text: "hello\u0000" },
      { ...pdf, firstPagePng: Buffer.alloc(100).toString("base64") },
      { ...photo, png: Buffer.alloc(100).toString("base64") },
    ])
      await expect(
        send(id, "Read", { ...ask, attachment: { kind: "files", files: [note, invalid] } }),
      ).rejects.toMatchObject({ status: 422 });
  });

  it("gives the model a message's files once, and keeps them with that message only", async () => {
    const { store, owner, other, models, request, send, settled, start } = await setup();
    await start();
    const opening = { ...request, model: "unknown", turn: withFiles(note, pdf) };
    const { id } = await owner.createConversation(opening);
    expect((await owner.createConversation(opening)).id).toBe(id);
    await settled(id);
    const first = JSON.stringify(models.requests.at(-1)!.messages);
    expect(first).toContain(pdf.text);
    // The page is a preview for people.
    expect(first).not.toContain(pdf.firstPagePng.slice(100, 200));
    expect(first).not.toContain("firstPagePng");

    await send(id, "Compare it with this", { ...withFiles(note, photo), model });
    await settled(id);
    expect(models.requests.at(-1)!.messages.at(-1)!.content).toContainEqual(
      expect.objectContaining({ type: "file", mediaType: "image/png" }),
    );
    expect(JSON.stringify(models.requests.at(-1)!.messages)).not.toContain(pdf.text);

    const events = await listAllEvents(owner, id);
    const opened = events.find((e) => e.type === "task.created")!;
    const followUp = events.find((e) => e.type === "user.message")!;
    expect(opened.payload).toMatchObject({ fileCount: 2 });
    expect(await owner.messageFiles(id, opened.seq)).toEqual([note, pdf]);
    expect(await owner.messageFiles(id, followUp.seq)).toEqual([note, photo]);
    await expect(other.messageFiles(id, followUp.seq)).rejects.toMatchObject({ status: 404 });
    await expect(owner.messageFiles(id, -1)).rejects.toMatchObject({ status: 400 });
    expect((await store.getTask(id))?.state).not.toHaveProperty("attachment");
    const saved = JSON.stringify([events, await store.loadTranscript(id)]);
    for (const value of [note.name, note.text, pdf.name, pdf.text, photo.png.slice(100, 200)])
      expect(saved).not.toContain(value);
  });

  it("takes files without a message, and still tells the model that they were sent", async () => {
    const { store, owner, models, request, send, settled, start } = await setup();
    await expect(owner.createConversation({ ...request, prompt: " " })).rejects.toMatchObject({
      status: 400,
    });
    const { id: staged } = await owner.uploadChatFile(note);
    const { id, title } = await owner.createConversation({
      ...request,
      prompt: "",
      turn: { ...ask, attachment: { kind: "uploads", ids: [staged] } },
    });
    expect(title).toBe(note.name);
    await start();
    await settled(id);
    const words = "[Sent files without a message.]";
    expect(promptOf(models.requests.at(-1)!)).toContain(note.text);
    expect(promptOf(models.requests.at(-1)!)).toContain(words);

    await expect(send(id, "", ask)).rejects.toMatchObject({ status: 400 });
    await send(id, "", withFiles(note, photo));
    await settled(id);
    // A model refuses a history with an empty message in it.
    const history = (await store.loadTranscript(id)) as { role: string; content: string }[];
    const asked = history.filter(({ role }) => role === "user");
    expect(asked.map(({ content }) => content)).toEqual([words, words]);

    const { title: several } = await owner.createConversation({
      ...request,
      requestId: randomUUID(),
      prompt: "",
      turn: withFiles(note, pdf, photo),
    });
    expect(several).toBe(note.name + " and 2 more files");
  });

  it("keeps in the history that files were sent when their turn is cancelled", async () => {
    const { store, owner, request } = await setup();
    const { id } = await owner.createConversation({
      ...request,
      prompt: "",
      turn: withFiles(note),
    });
    await owner.cancel(id);
    expect(await store.loadTranscript(id)).toMatchObject([
      { role: "user", content: "[Sent files without a message.]" },
      { role: "assistant" },
    ]);
  });

  it("drops the files of a turn that is cancelled before it starts", async () => {
    const { store, owner, request } = await setup();
    const { id } = await owner.createConversation({ ...request, turn: withFiles(note) });
    expect((await owner.cancel(id)).status).toBe("cancelled");
    expect((await store.getTask(id))?.state).not.toHaveProperty("attachment");
  });

  it("shortens a long history and goes on from the summary", async () => {
    const { pool, store, owner, models, request, send, settled, start } = await setup();
    await start();
    const { id } = await owner.createConversation(request);
    await settled(id);
    const history = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: "x".repeat(15000),
    }));
    await pool.query("UPDATE task_transcripts SET messages=$2 WHERE task_id=$1", [
      id,
      JSON.stringify(history),
    ]);
    await send(id, "Go on", ask);
    await settled(id);
    expect(JSON.stringify(models.requests.at(-1)!.messages)).toContain(
      "Long conversation summary.",
    );
    const transcript = JSON.stringify(await store.loadTranscript(id));
    expect(transcript).toContain("Long conversation summary.");
    expect(transcript.length).toBeLessThan(150_000);
    const events = await listAllEvents(owner, id);
    expect(events.some((e) => e.type === "task.log" && e.payload.compacting === true)).toBe(true);
    const answers = events.filter((e) => e.type === "task.completed");
    expect(answers).toHaveLength(2);
    for (const answer of answers) conversationEventSchema.parse(answer);
  });

  it("makes a change once, however often the message arrives", async () => {
    const { store, owner, fixture, models, request, send, settled, start } = await setup();
    const stop = await start();
    const { id } = await owner.createConversation(request);
    await settled(id);
    const key = randomUUID();
    const change = () => send(id, "Rename valid to isValid", { intent: "edit" }, key);
    await Promise.all([change(), change()]);
    const worker = randomUUID();
    const execution = await vi.waitFor(
      async () => {
        const work = (await store.claimWork(worker, 30_000, { max: 2, perUser: 2 }))?.execution;
        if (!work) throw new Error("Waiting for the edit");
        return work;
      },
      { timeout: 6000 },
    );
    expect(execution.operation.command).toBe("Edit files");
    expect(execution.proposal?.files[0]?.after).toContain("isValid");
    // What decides on the edit is the message, not the files it is about.
    const check = models.requests.find((r) => r.system.startsWith("Classify user intent"))!;
    expect(promptOf(check)).toBe("Rename valid to isValid");
    const update = (change: ExecutionUpdate) =>
      store.executionUpdate(id, worker, execution.lease, change);
    for (const phase of ["checkout", "setup"] as const) expect(await update({ phase })).toBe("ok");
    expect(await update({ phase: "running", actualSha: fixture.head })).toBe("ok");
    // The service restarts while the change is under way.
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
    await start();
    await settled(id);
    const { draft } = await owner.taskChanges(id);
    expect(draft?.current?.digest).toBe(execution.proposal!.digest);
    const events = await listAllEvents(owner, id);
    expect(events.filter((e) => e.type === "user.message")).toHaveLength(1);
  });

  it("stages uploads for one message of the person who sent them", async () => {
    const { pool, store, owner, other, models, request, settled, start } = await setup();
    await start();
    await expect(owner.uploadChatFile({ ...note, name: ".." })).rejects.toMatchObject({
      status: 422,
    });
    const { id: discarded } = await owner.uploadChatFile(note);
    await owner.discardChatUpload(discarded);
    const { id: a } = await owner.uploadChatFile(pdf);
    const { id: b } = await owner.uploadChatFile(note);
    expect(models.requests).toEqual([]);
    const staged = (...ids: string[]) =>
      ({ ...ask, attachment: { kind: "uploads", ids } }) as const;
    const upload = { ...request, turn: staged(b, a) };
    await expect(other.createConversation(upload)).rejects.toMatchObject({ status: 422 });
    await other.discardChatUpload(a);
    const { id: long } = await owner.uploadChatFile({ ...note, text: "a".repeat(48000) });
    for (const [turn, status] of [
      [staged(b, b), 400],
      [staged(b, discarded), 422],
      [staged(b, long), 422],
    ] as const)
      await expect(owner.createConversation({ ...upload, turn })).rejects.toMatchObject({ status });
    await owner.discardChatUpload(long);

    const { id } = await owner.createConversation(upload);
    expect((await owner.createConversation(upload)).id).toBe(id);
    // Used once, they are gone for any other message.
    await expect(
      owner.createConversation({ ...upload, requestId: randomUUID() }),
    ).rejects.toMatchObject({ status: 422 });
    await settled(id);
    expect(promptOf(models.requests.at(-1)!)).toContain(pdf.text);

    // Together these exceed even the inline HTTP body limit.
    const photos = Array.from({ length: 5 }, (_, i) => ({ ...photo, name: `photo-${i}.png` }));
    const pictures = await Promise.all(photos.map((item) => owner.uploadChatFile(item)));
    const next = {
      requestId: randomUUID(),
      text: "Check this",
      turn: staged(...pictures.map((item) => item.id)),
    };
    await owner.sendMessage(id, next);
    await owner.sendMessage(id, next);
    await settled(id);
    const sent = models.requests.at(-1)!.messages.at(-1)!.content as { type: string }[];
    expect(sent.filter((part) => part.type === "file")).toHaveLength(5);
    const events = await listAllEvents(owner, id);
    const messages = events.filter((e) => e.type === "user.message");
    expect(messages).toHaveLength(1);
    expect(await owner.messageFiles(id, messages[0]!.seq)).toEqual(photos);
    expect((await pool.query("SELECT 1 FROM chat_uploads")).rows).toEqual([]);
    const saved = JSON.stringify([events, await store.loadTranscript(id)]);
    for (const value of [a, b, ...pictures.map((item) => item.id), photo.name])
      expect(saved).not.toContain(value);
  });
});

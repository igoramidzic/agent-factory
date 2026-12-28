import { randomUUID } from "node:crypto";
import { conversationEventSchema, listAllEvents } from "@af/client/browser";
import { loadEnv, type ChatTurn } from "@af/core";
import { createGitFixture, promptOf, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { createTokenAuth } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationRepositories } from "../src/repositories";
import { signIn } from "./fixture";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const plan = { title: "Reject empty emails", text: "Check the address in `auth.ts` first." };
const present = (text: string) => ({
  tool: "present_plan",
  input: { title: plan.title, plan: text },
});
const edit = {
  tool: "edit_files",
  input: {
    edits: [{ action: "replace", path: "auth.ts", old_text: "valid", new_text: "isValid" }],
  },
};
const edits = { intent: "edit" } as const;
const planning = { ...edits, planning: true };

/** A chat about one repository in plan mode, and someone else who may use that repository too. */
async function setup() {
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
            { name: "sample", slug: fixture.path, aliases: [], description: "", readOnly: false },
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
    store,
    auth: createTokenAuth(store),
    chat: { shell: true, unisolated: false, web: false, autoPublish: true, publishes: [] },
    privateRepositories: repositories,
    storeDraft: store.taskDraft.bind(store),
  });
  cleanup.push(() => app.close());
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const [owner, other] = await Promise.all(members.map((email) => signIn(store, baseUrl, email)));
  const models = new ScriptedModel((_, request) => {
    if (promptOf(request).includes("Trim it too")) return [[present("Trim, then check.")]];
    // The first try at an edit shows that plan mode has no such tool.
    return [[edit], [present(plan.text)]];
  });
  const warn = vi.fn();
  cleanup.push(await startConversations(store, models, env, warn, { repositories }));
  const { id } = await owner!.createConversation({
    repo: "sample",
    baseBranch: "main",
    requestId: randomUUID(),
    prompt: "Reject empty emails",
    turn: planning,
  });
  const chat = {
    id,
    store,
    owner: owner!,
    other: other!,
    models,
    warn,
    send: (text: string, turn?: ChatTurn & { approvesPlan?: number }) =>
      owner!.sendMessage(id, { text, requestId: randomUUID(), ...(turn && { turn }) }),
    settled: (turns: number) =>
      vi.waitFor(
        async () => expect(await owner!.getTask(id)).toMatchObject({ status: "completed", turns }),
        { timeout: 9000 },
      ),
    /** The plans of the chat, each with the event that holds it. */
    plans: async () =>
      (await listAllEvents(owner!, id)).flatMap((event) => {
        const parsed = conversationEventSchema.safeParse(event).data;
        return parsed?.type === "task.completed" && parsed.payload.plan
          ? [{ seq: parsed.seq, ...parsed.payload.plan }]
          : [];
      }),
  };
  await chat.settled(1);
  return chat;
}

describe.skipIf(!hasTestDatabase)("a chat in plan mode", { timeout: 40_000 }, () => {
  it("ends with a plan and has changed nothing", async () => {
    const { id, owner, other, plans, models, warn } = await setup();
    expect(await plans()).toMatchObject([plan]);
    expect((await owner.taskChanges(id)).draft).toBeUndefined();
    const detail = await owner.getTask(id);
    expect(detail).toMatchObject({ planReady: true, chat: { planning: true } });
    expect((await owner.listTasks()).tasks).toMatchObject([{ id, planReady: true }]);
    // The model never had a tool to change files with, whatever it tried.
    expect(models.requests.flatMap((r) => r.tools.map(({ name }) => name))).not.toContain(
      "edit_files",
    );
    expect(warn).not.toHaveBeenCalled();
    // Whoever the chat is shared with reads the plan, and not only that there is one.
    const { preview } = await owner.chatShare(id);
    expect(preview!.messages.at(-1)).toMatchObject({
      role: "assistant",
      text: expect.stringContaining("# Reject empty emails\n\n" + plan.text) as string,
    });
    // Nobody else reads the plan or decides on it.
    const { seq } = (await plans())[0]!;
    await expect(other.getTask(id)).rejects.toMatchObject({ status: 404 });
    await expect(
      other.sendMessage(id, { text: "Go", turn: { ...edits, approvesPlan: seq } }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await owner.getTask(id)).toMatchObject({ planReady: true, turns: 1 });
  });

  it("plans again when told what to change, and only the new plan can be accepted", async () => {
    const { id, owner, plans, send, settled } = await setup();
    const [first] = await plans();
    expect(await send("Trim it too")).not.toHaveProperty("planReady");
    await settled(2);
    expect(await plans()).toMatchObject([plan, { text: "Trim, then check." }]);
    expect(await owner.getTask(id)).toMatchObject({ planReady: true, chat: { planning: true } });
    await expect(send("Go", { ...edits, approvesPlan: first!.seq })).rejects.toMatchObject({
      status: 409,
    });
    expect((await owner.taskChanges(id)).draft).toBeUndefined();
  });

  it("goes ahead once the plan is accepted, without judging the words again", async () => {
    const { id, owner, store, plans, send, models } = await setup();
    const { seq } = (await plans())[0]!;
    const before = models.requests.length;
    await send("Go ahead and implement this plan.", { ...edits, approvesPlan: seq });
    const execution = await vi.waitFor(
      async () => {
        const work = (await store.claimWork(randomUUID(), 30_000, { max: 2, perUser: 2 }))
          ?.execution;
        if (!work) throw new Error("Waiting for the edit");
        return work;
      },
      { timeout: 6000 },
    );
    expect(execution.proposal?.files[0]?.after).toContain("isValid");
    const asked = models.requests.slice(before);
    expect(asked.some(({ system }) => system.startsWith("Classify user intent"))).toBe(false);
    expect(asked[0]!.tools.map(({ name }) => name)).not.toContain("present_plan");
    expect(promptOf(asked[0]!)).toContain(plan.text);
    const detail = await owner.getTask(id);
    expect(detail).not.toHaveProperty("planReady");
    expect(detail.chat).not.toHaveProperty("planning");
  });

  it("goes on as any chat does once the mode is turned off", async () => {
    const { id, owner, send, plans } = await setup();
    const { seq } = (await plans())[0]!;
    await send("Trim it too", { intent: "ask", planning: false });
    const detail = await owner.getTask(id);
    expect(detail).not.toHaveProperty("planReady");
    expect(detail.chat).not.toHaveProperty("planning");
    await expect(send("Go", { ...edits, approvesPlan: seq })).rejects.toMatchObject({
      status: 409,
    });
  });
});

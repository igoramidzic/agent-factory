import { randomUUID } from "node:crypto";
import { initialState, memoryLimits, type MemoryChanges } from "@af/core";
import { describe, expect, it } from "vitest";
import type { PgStore } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedUser } from "./helpers";

const remember = (text: string, ...replaces: string[]): MemoryChanges => ({
  remember: [{ text, replaces }],
  forget: [],
});
const texts = async (store: PgStore, user: string) =>
  (await store.memories.read(user)).memories.map(({ text }) => text);

/** The change's result, or a failure of the test when it was refused. */
async function changed(result: ReturnType<PgStore["changeMemories"]>) {
  const done = await result;
  if ("refused" in done) throw new Error("refused: " + done.refused);
  return done;
}

async function running(store: PgStore, requesterId: string) {
  const task = await store.createTask({
    requesterId,
    requestId: randomUUID(),
    title: "Chat",
    prompt: "Hello",
    state: initialState(),
    options: { workflow: "conversation", model: "model-a" },
  });
  const worker = "conversation:" + randomUUID();
  expect((await store.claimConversation(worker, 60000, 8))?.id).toBe(task.id);
  return { id: task.id, worker };
}

describe.skipIf(!hasTestDatabase)("memories", () => {
  it("adds, edits in place, merges and forgets, for one person alone", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const ada = (await seedUser(db, "ada@example.com")).id;
      const eve = (await seedUser(db, "eve@example.com")).id;
      expect(await store.memories.read(ada)).toEqual({ enabled: true, memories: [] });
      const { memories } = await changed(
        store.changeMemories(ada, {
          remember: ["Uses npm", "Likes tea", "Likes green tea"].map((text) => ({
            text,
            replaces: [],
          })),
          forget: [],
        }),
      );
      const [npm, tea, green] = memories.map(({ id }) => id) as [string, string, string];
      expect(await texts(store, ada)).toEqual(["Uses npm", "Likes tea", "Likes green tea"]);

      // An edit keeps its ID, its place and when it was first saved.
      const edited = await changed(store.changeMemories(ada, remember("Uses pnpm", npm)));
      expect(edited.update).toEqual({ saved: [npm], forgotten: 0 });
      expect(edited.memories[0]).toMatchObject({ text: "Uses pnpm" });
      const { rows } = await db.pool.query<{ kept: boolean }>(
        "SELECT created_at < updated_at AS kept FROM memories WHERE id=$1",
        [npm],
      );
      expect(rows).toEqual([{ kept: true }]);

      const merged = await changed(
        store.changeMemories(ada, remember("Likes tea, green above all", tea, green)),
      );
      expect(merged.update).toEqual({ saved: [tea], forgotten: 0 });
      expect(await texts(store, ada)).toEqual(["Uses pnpm", "Likes tea, green above all"]);

      // Said again, it is still one memory, also when an edit makes two alike.
      expect((await changed(store.changeMemories(ada, remember("uses PNPM")))).update).toEqual({
        saved: [npm],
        forgotten: 0,
      });
      await changed(store.changeMemories(ada, remember("Uses pnpm", tea)));
      expect(await texts(store, ada)).toEqual(["Uses pnpm"]);

      // Nobody else's memories can be named, and a refused change does nothing at all.
      expect(await store.changeMemories(eve, remember("Mine now", npm))).toEqual({
        refused: "unknown",
      });
      expect(
        await store.changeMemories(ada, { ...remember("Likes coffee"), forget: [randomUUID()] }),
      ).toEqual({ refused: "unknown" });
      expect(await texts(store, ada)).toEqual(["Uses pnpm"]);
      expect(await texts(store, eve)).toEqual([]);

      const forgot = await changed(store.changeMemories(ada, { remember: [], forget: [npm] }));
      expect(forgot).toEqual({ memories: [], update: { saved: [], forgotten: 1 } });
      await changed(store.changeMemories(eve, remember("Likes tea")));
      await store.memories.clear(ada);
      expect(await texts(store, eve)).toEqual(["Likes tea"]);
    } finally {
      await db.cleanup();
    }
  });

  it("holds the limit when several chats learn at once, and still allows edits", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const { id } = await seedUser(db, "ada@example.com");
      await pool.query(
        "INSERT INTO memories (user_id, text) SELECT $1, 'Fact ' || n FROM generate_series(1, $2::int) n",
        [id, memoryLimits.total - 1],
      );
      const results = await Promise.all(
        ["One", "Two", "Three"].map((text) => store.changeMemories(id, remember(text))),
      );
      expect(results.filter((result) => "refused" in result)).toEqual([
        { refused: "full" },
        { refused: "full" },
      ]);
      const { memories } = await store.memories.read(id);
      expect(memories).toHaveLength(memoryLimits.total);
      const [first, second] = memories;
      expect(await store.changeMemories(id, remember("Changed", first!.id))).toHaveProperty(
        "update",
      );
      // Two make room for one, which leaves room for another.
      await changed(store.changeMemories(id, remember("Merged", first!.id, second!.id)));
      await changed(store.changeMemories(id, remember("Four")));
      expect(await store.changeMemories(id, remember("Five"))).toEqual({ refused: "full" });
    } finally {
      await db.cleanup();
    }
  });

  it("learns only for the turn that holds the chat, while memory is on, and outlives it", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const { id } = await seedUser(db, "ada@example.com");
      const chat = await running(store, id);
      expect(await store.learnMemories(chat.id, "conversation:other", remember("No"))).toEqual({
        refused: "lease",
      });
      await store.learnMemories(chat.id, chat.worker, remember("Uses pnpm"));
      expect((await store.memories.read(id)).memories).toMatchObject([
        { text: "Uses pnpm", taskId: chat.id },
      ]);

      await store.memories.setEnabled(id, false);
      expect(await store.learnMemories(chat.id, chat.worker, remember("No"))).toEqual({
        refused: "off",
      });
      // Turned off, they are kept, and their owner can still change them.
      await changed(store.changeMemories(id, remember("Likes tea")));
      expect(await store.memories.read(id)).toMatchObject({
        enabled: false,
        memories: [{ text: "Uses pnpm" }, { text: "Likes tea" }],
      });

      await pool.query("DELETE FROM tasks WHERE id=$1", [chat.id]);
      const [kept] = (await store.memories.read(id)).memories;
      expect(kept).toMatchObject({ text: "Uses pnpm" });
      expect(kept).not.toHaveProperty("taskId");
    } finally {
      await db.cleanup();
    }
  });
});

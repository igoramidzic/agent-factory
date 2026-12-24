import { randomUUID } from "node:crypto";
import { documentLimits, initialState, type Task } from "@af/core";
import { describe, expect, it } from "vitest";
import type { PgStore } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedUser } from "./helpers";

async function running(store: PgStore, requesterId: string) {
  const task = await store.createTask({
    requesterId,
    requestId: randomUUID(),
    title: "Costs",
    prompt: "Write up the costs",
    state: initialState(),
    options: { workflow: "conversation", model: "model-a" },
  });
  const worker = "conversation:" + randomUUID();
  expect((await store.claimConversation(worker, 60000, 8))?.id).toBe(task.id);
  return { task, worker };
}
const save = (
  store: PgStore,
  { task, worker }: { task: Pick<Task, "id">; worker: string },
  content: string,
  more: { name?: string; title?: string; base?: number } = {},
) => store.saveDocument(task.id, worker, { name: "costs.md", title: "Costs", content, ...more });

describe.skipIf(!hasTestDatabase)("documents", () => {
  it("keeps every version of a document and finds it by name or ID in its own chat", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "ada@example.com");
      const chat = await running(store, user.id);
      const first = await save(store, chat, "one");
      expect(first).toMatchObject({
        saved: { name: "costs.md", title: "Costs", version: 1, characters: 3 },
      });
      if (!("saved" in first)) throw new Error("not saved");
      const { id } = first.saved;
      // The name is the handle whatever its case, and keeps the spelling it was given first.
      expect(
        await save(store, chat, "two", { name: "Costs.MD", title: "All costs" }),
      ).toMatchObject({
        saved: { id, name: "costs.md", title: "All costs", version: 2 },
      });
      // The same text again, as after a restart, is no new version.
      expect(await save(store, chat, "two", { title: "All costs" })).toMatchObject({
        saved: { version: 2 },
        unchanged: true,
      });
      // An edit of a version that is no longer the latest is refused.
      expect(await save(store, chat, "three", { base: 1 })).toEqual({ refused: "changed" });
      expect(await save(store, chat, "x", { name: "new.md", base: 1 })).toEqual({
        refused: "changed",
      });

      expect(await store.documents.list(chat.task.id)).toMatchObject([
        { id, name: "costs.md", title: "All costs", version: 2, characters: 3 },
      ]);
      expect(await store.documents.read(chat.task.id, { name: "COSTS.md" })).toMatchObject({
        id,
        version: 2,
        content: "two",
        versions: [{ version: 1 }, { version: 2 }],
      });
      expect(await store.documents.read(chat.task.id, { id }, 1)).toMatchObject({
        title: "Costs",
        version: 1,
        content: "one",
      });
      expect(await store.documents.read(chat.task.id, { id }, 3)).toBeNull();
      expect(await store.documents.read(randomUUID(), { id })).toBeNull();

      await pool.query("DELETE FROM tasks WHERE id=$1", [chat.task.id]);
      expect((await pool.query("SELECT 1 FROM document_versions")).rowCount).toBe(0);
    } finally {
      await db.cleanup();
    }
  });

  it("fills a version in place while it has sections to be written", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const chat = await running(store, (await seedUser(db, "ada@example.com")).id);
      const outline = "# Costs\n<!-- pending: Rent -->\n<!-- pending: Food -->";
      expect(await save(store, chat, outline)).toMatchObject({ saved: { version: 1, pending: 2 } });
      const half = outline.replace("<!-- pending: Rent -->", "Rent is 5.");
      expect(await save(store, chat, half, { base: 1 })).toMatchObject({
        saved: { version: 1, pending: 1 },
      });
      expect(await store.documents.list(chat.task.id)).toMatchObject([{ version: 1, pending: 1 }]);
      const whole = await save(store, chat, "# Costs\nRent is 5. Food is 3.", { base: 1 });
      expect(whole).toMatchObject({ saved: { version: 1 } });
      expect(whole).not.toHaveProperty("saved.pending");
      // Complete now, so the next change is a version of its own.
      expect(await save(store, chat, "# Costs\nAll free.")).toMatchObject({
        saved: { version: 2 },
      });
      const read = await store.documents.read(chat.task.id, { name: "costs.md" }, 1);
      expect(read).toMatchObject({ content: "# Costs\nRent is 5. Food is 3." });
      expect(read!.versions).toHaveLength(2);
    } finally {
      await db.cleanup();
    }
  });

  it("saves only for the turn that holds the chat, up to the limits", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const user = await seedUser(db, "ada@example.com");
      const chat = await running(store, user.id);
      expect(await save(store, { ...chat, worker: "conversation:other" }, "one")).toEqual({
        refused: "lease",
      });
      await pool.query(
        `INSERT INTO documents (task_id, name, title, version)
         SELECT $1, n || '.md', 'T', $2 FROM generate_series(1, $3::int) n`,
        [chat.task.id, documentLimits.versions, documentLimits.perChat],
      );
      await pool.query(
        `INSERT INTO document_versions (document_id, version, title, content)
         SELECT id, version, title, 'old' FROM documents`,
      );
      expect(await save(store, chat, "one")).toEqual({ refused: "documents" });
      expect(await save(store, chat, "one", { name: "1.md" })).toEqual({ refused: "versions" });
      await pool.query("UPDATE tasks SET cancel_requested=true WHERE id=$1", [chat.task.id]);
      expect(await save(store, chat, "one")).toEqual({ refused: "lease" });
    } finally {
      await db.cleanup();
    }
  });
});

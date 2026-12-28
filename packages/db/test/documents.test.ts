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

  it("lists what all chats of a person hold, the latest first, by kind, text and page", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const { documents } = store;
      const [ada, eve] = [
        await seedUser(db, "ada@example.com"),
        await seedUser(db, "eve@example.com"),
      ];
      const [budget, launch, foreign] = [
        await running(store, ada.id),
        await running(store, ada.id),
        await running(store, eve.id),
      ];
      await pool.query("UPDATE tasks SET title='Launch' WHERE id=$1", [launch.task.id]);
      await save(store, budget, "one");
      await save(store, budget, "a,b", { name: "50%.CSV", title: "Rows" });
      await save(store, launch, "<p>", { name: "page.html", title: "Page" });
      await save(store, launch, "SELECT 1", { name: "query.sql", title: "Query" });
      await save(store, foreign, "secret");
      // The first is written again, so it leads. The others were written at the same moment.
      await pool.query("UPDATE documents SET updated_at='2026-01-01T00:00:00.123456Z'");
      await save(store, budget, "two");

      const list = async (filter: Partial<Parameters<typeof documents.listForUser>[1]> = {}) =>
        documents.listForUser(ada.id, { limit: 10, ...filter });
      const names = async (filter: Parameters<typeof list>[0]) =>
        (await list(filter)).artifacts.map(({ name }) => name).sort();
      const all = await list();
      expect(all.next).toBeNull();
      expect(all.artifacts).toHaveLength(4);
      expect(all.artifacts[0]).toMatchObject({
        name: "costs.md",
        title: "Costs",
        version: 2,
        chat: { id: budget.task.id, title: "Costs", archived: false },
      });

      expect(await names({ kind: "markdown" })).toEqual(["costs.md"]);
      expect(await names({ kind: "csv" })).toEqual(["50%.CSV"]);
      expect(await names({ kind: "text" })).toEqual(["query.sql"]);
      // By title, by file name, where a percent sign is only that, and by the chat's title.
      expect(await names({ search: "PAGE" })).toEqual(["page.html"]);
      expect(await names({ search: "%" })).toEqual(["50%.CSV"]);
      expect(await names({ search: "launch" })).toEqual(["page.html", "query.sql"]);
      expect(await names({ search: "launch", kind: "html" })).toEqual(["page.html"]);

      const paged = [];
      let after: Awaited<ReturnType<typeof list>>["next"] | undefined;
      do {
        const page = await list({ limit: 1, ...(after && { after }) });
        paged.push(...page.artifacts);
        after = page.next;
      } while (after);
      expect(paged).toEqual(all.artifacts);

      // What an archived chat wrote is still there.
      await pool.query("UPDATE tasks SET archived_at=now() WHERE id=$1", [budget.task.id]);
      const { id } = all.artifacts[0]!;
      expect(await documents.findForUser(ada.id, id)).toMatchObject({
        id,
        chat: { archived: true },
      });
      expect(await list()).toMatchObject({ artifacts: { length: 4 } });
      expect(await documents.findForUser(eve.id, id)).toBeNull();
      expect((await documents.listForUser(eve.id, { limit: 10 })).artifacts).toHaveLength(1);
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

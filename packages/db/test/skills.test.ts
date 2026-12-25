import { randomUUID } from "node:crypto";
import { initialState, skillLimits } from "@af/core";
import { describe, expect, it } from "vitest";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedUser } from "./helpers";

const skill = (name: string) => ({ name, description: `Do ${name}.`, instructions: "Step one." });

describe.skipIf(!hasTestDatabase)("skills", () => {
  it("keeps each person's skills apart, and edits only what was read", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const ada = (await seedUser(db, "ada@example.com")).id;
      const eve = (await seedUser(db, "eve@example.com")).id;
      const saved = await store.saveSkill(ada, skill("fix-tests"));
      expect(saved).toMatchObject({ ...skill("fix-tests"), version: 1 });
      // Another person can use the same name.
      await store.saveSkill(eve, skill("fix-tests"));
      const listed = await store.skills.list(ada);
      expect(listed).toMatchObject([{ id: saved.id, name: "fix-tests" }]);
      expect(listed[0]).not.toHaveProperty("instructions");

      await expect(store.saveSkill(ada, skill("fix-tests"))).rejects.toMatchObject({
        code: "conflict",
      });
      const edit = { ...skill("repair-tests"), id: saved.id, version: 1 };
      expect(await store.saveSkill(ada, edit)).toMatchObject({
        id: saved.id,
        name: "repair-tests",
        version: 2,
      });
      await expect(store.saveSkill(ada, edit)).rejects.toMatchObject({ code: "conflict" });

      const missing = { code: "not_found" };
      await expect(store.saveSkill(eve, { ...edit, version: 2 })).rejects.toMatchObject(missing);
      await expect(store.skills.read(eve, saved.id)).rejects.toMatchObject(missing);
      await expect(store.skills.delete(eve, saved.id)).rejects.toMatchObject(missing);
      expect(await store.skills.delete(ada, saved.id)).toMatchObject({ name: "repair-tests" });
      expect(await store.skills.list(ada)).toEqual([]);
      expect(await store.skills.list(eve)).toHaveLength(1);
    } finally {
      await db.cleanup();
    }
  });

  it("holds the limit when several are saved at once", async () => {
    const db = await createTestDatabase();
    try {
      const ada = (await seedUser(db, "ada@example.com")).id;
      const saves = await Promise.allSettled(
        Array.from({ length: skillLimits.total + 3 }, (_, n) =>
          db.store.saveSkill(ada, skill(`skill-${n}`)),
        ),
      );
      expect(saves.filter(({ status }) => status === "rejected")).toHaveLength(3);
      expect(await db.store.skills.list(ada)).toHaveLength(skillLimits.total);
    } finally {
      await db.cleanup();
    }
  });

  it("works by the last skill the requester named, up to what the turn has read", async () => {
    const db = await createTestDatabase();
    try {
      const { store, pool } = db;
      const ada = (await seedUser(db, "ada@example.com")).id;
      const eve = (await seedUser(db, "eve@example.com")).id;
      await store.saveSkill(ada, skill("fix-tests"));
      await store.saveSkill(ada, skill("review"));
      await store.saveSkill(eve, skill("deploy"));
      const task = await store.createTask({
        requesterId: ada,
        requestId: randomUUID(),
        title: "Chat",
        prompt: "/fix-tests\nin billing",
        state: initialState(),
        options: { workflow: "conversation", model: "model-a" },
      });
      const { rows } = await pool.query<{ seq: string }>(
        "SELECT coalesce(max(seq),0) AS seq FROM task_events WHERE task_id=$1",
        [task.id],
      );
      let seq = Number(rows[0]!.seq);
      const say = async (text: string, from?: object) => {
        await pool.query(
          "INSERT INTO task_events (task_id, seq, type, payload) VALUES ($1, $2, 'user.message', $3)",
          [task.id, ++seq, JSON.stringify({ text, ...(from && { from }) })],
        );
        return seq;
      };
      const active = async (through: number) => (await store.skills.inChat(task.id, through))?.name;
      expect(await active(0)).toBe("fix-tests");
      expect(await active(await say("Thanks, now /review it"))).toBe("fix-tests");
      expect(await active(await say("/deploy"))).toBe("fix-tests");
      expect(await active(await say("/review/src"))).toBe("fix-tests");
      expect(await active(await say("/review", { kind: "parent", taskId: task.id }))).toBe(
        "fix-tests",
      );
      const before = seq;
      expect(await active(await say("/review the change"))).toBe("review");
      expect(await active(before)).toBe("fix-tests");
      expect(await store.skills.has(ada, ["deploy"])).toBe(false);
      expect(await store.skills.has(ada, ["deploy", "review"])).toBe(true);
    } finally {
      await db.cleanup();
    }
  });
});

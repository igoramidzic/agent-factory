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

  it("counts each turn that used a skill once, for its owner only", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const ada = (await seedUser(db, "ada@example.com")).id;
      const eve = (await seedUser(db, "eve@example.com")).id;
      const notes = await store.saveSkill(ada, skill("notes"));
      const deploy = await store.saveSkill(ada, { ...skill("deploy"), automatic: false });
      const other = await store.saveSkill(eve, skill("other"));
      expect(notes).toMatchObject({ automatic: true, uses: 0, lastUsedAt: null });
      expect(deploy.automatic).toBe(false);

      const task = await store.createTask({
        requesterId: ada,
        requestId: randomUUID(),
        title: "Chat",
        prompt: "Write the notes",
        state: initialState(),
        options: { workflow: "conversation", model: "model-a" },
      });
      const use = (turn: number, id: string, automatic = true) =>
        store.skills.use(task.id, turn, id, { automatic });
      expect(await use(1, notes.id)).toMatchObject({ instructions: "Step one.", uses: 1 });
      expect(await use(1, notes.id)).toMatchObject({ uses: 1 });
      expect(await use(2, notes.id, false)).toMatchObject({ uses: 2 });
      expect(await use(1, deploy.id)).toMatchObject({ uses: 1 });
      expect(await use(1, other.id)).toBeNull();
      expect((await store.skills.usedIn(task.id, 1)).map(({ name }) => name)).toEqual([
        "notes",
        "deploy",
      ]);
      // The message named that one, so the turn finds it there.
      expect(await store.skills.usedIn(task.id, 2)).toEqual([]);

      const [, listed] = await store.skills.list(ada);
      expect(listed).toMatchObject({ name: "notes", uses: 2 });
      expect(Date.parse(listed!.lastUsedAt!)).not.toBeNaN();
      // An edit keeps the switch unless it changes it, and the count either way.
      const edit = { ...skill("deploy"), id: deploy.id };
      expect(await store.saveSkill(ada, { ...edit, version: 1 })).toMatchObject({
        automatic: false,
        uses: 1,
      });
      expect(await store.saveSkill(ada, { ...edit, version: 2, automatic: true })).toMatchObject({
        automatic: true,
        uses: 1,
      });
      await store.skills.delete(ada, notes.id);
      expect(await use(3, notes.id)).toBeNull();
      expect((await store.skills.usedIn(task.id, 1)).map(({ name }) => name)).toEqual(["deploy"]);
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
      const active = async (through: number) => {
        const skill = await store.skills.inChat(task.id, through);
        return typeof skill === "string" ? "built-in " + skill : skill?.name;
      };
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
      expect(await active(await say("/create-skill for release notes"))).toBe(
        "built-in create-skill",
      );
      expect(await active(await say("/review again"))).toBe("review");
      expect(await store.skills.has(ada, ["create-skill"])).toBe(true);
      expect(await store.skills.has(ada, ["deploy"])).toBe(false);
      expect(await store.skills.has(ada, ["deploy", "review"])).toBe(true);
    } finally {
      await db.cleanup();
    }
  });

  it("keeps one open draft for each chat, and saves it as it was shown", async () => {
    const db = await createTestDatabase();
    try {
      const { store } = db;
      const ada = (await seedUser(db, "ada@example.com")).id;
      const task = await store.createTask({
        requesterId: ada,
        requestId: randomUUID(),
        title: "Chat",
        prompt: "/create-skill",
        state: initialState(),
        options: { workflow: "conversation", model: "model-a" },
      });
      const worker = "conversation:" + randomUUID();
      const propose = (turn: number, name: string, changes?: { id: string; version: number }) =>
        store.proposeSkill(task.id, worker, turn, skill(name), changes);
      // Only the worker that runs the turn can write one.
      expect(await propose(1, "notes")).toEqual({ refused: "lease" });
      expect((await store.claimConversation(worker, 60000, 8))?.id).toBe(task.id);
      const drafted = async (...input: Parameters<typeof propose>) => {
        const result = await propose(...input);
        if (!("draft" in result)) throw new Error("Refused: " + result.refused);
        return result.draft.id;
      };
      const statuses = async () =>
        (await store.skillDrafts.list(task.id)).map(({ name, status }) => [name, status]);

      const first = await drafted(1, "notes");
      expect(await drafted(1, "release-notes")).toBe(first);
      const second = await drafted(2, "changelog");
      expect(await statuses()).toEqual([
        ["release-notes", "replaced"],
        ["changelog", "pending"],
      ]);
      const save = (turn: number, id: string, more = {}) =>
        store.saveProposedSkill({ taskId: task.id, worker, turn, through: 1, ...more }, id);
      // Only a later turn can save one, once the person has seen it.
      expect(await save(2, second)).toBe("gone");
      expect(await save(3, first)).toBe("gone");
      expect(await save(3, second, { worker: "conversation:" + randomUUID() })).toBe("lease");
      expect(await store.skillDrafts.open(task.id, 3)).toBeNull();
      await db.pool.query(
        `INSERT INTO task_events(task_id, type, payload) VALUES ($1, 'task.completed', '{"turn":2}')`,
        [task.id],
      );
      expect(await store.skillDrafts.open(task.id, 3)).toMatchObject({ id: second, acted: false });

      // A name that is taken by now leaves the draft open.
      const taken = await store.saveSkill(ada, skill("changelog"));
      await expect(save(3, second)).rejects.toMatchObject({ code: "conflict" });
      await store.skills.delete(ada, taken.id);
      expect(await save(3, second)).toBeUndefined();
      expect(await save(3, second)).toBe("gone");
      // The turn that saved it and the one after it know. Later it is over.
      expect(await store.skillDrafts.open(task.id, 3)).toMatchObject({ acted: true });
      expect(await store.skillDrafts.open(task.id, 4)).toMatchObject({ status: "saved" });
      expect(await store.skillDrafts.open(task.id, 5)).toBeNull();
      expect(await propose(2, "other")).toEqual({ refused: "decided" });
      expect(await propose(4, "changelog")).toEqual({ refused: "taken" });

      // A new version of a skill changes it, but not over an edit the agent never saw.
      const { id } = (await store.skills.list(ada))[0]!;
      const third = await drafted(4, "changelog", { id, version: 1 });
      expect(await store.skillDrafts.latest(task.id, 4)).toMatchObject({ revision: true });
      expect(await store.skillDrafts.latest(task.id, 3)).toBeNull();
      await store.saveSkill(ada, { ...skill("changelog"), id, version: 1 });
      await expect(save(5, third)).rejects.toThrow("changed this skill after you read it");
      const fourth = await drafted(5, "changelog", { id, version: 2 });
      expect(await save(6, fourth)).toBeUndefined();
      expect(await store.skills.read(ada, id)).toMatchObject({ version: 3 });

      // Once that skill is deleted, the draft makes a new one.
      const fifth = await drafted(6, "changelog", { id, version: 3 });
      await store.skills.delete(ada, id);
      expect(await propose(7, "changelog", { id, version: 3 })).toEqual({ refused: "gone" });
      expect(await save(7, fifth)).toBeUndefined();
      expect((await store.skills.list(ada)).map(({ name }) => name)).toEqual(["changelog"]);
    } finally {
      await db.cleanup();
    }
  });
});

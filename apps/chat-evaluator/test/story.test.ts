import { randomUUID } from "node:crypto";
import type { Moment } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it } from "vitest";
import type { Trial } from "../src/store";
import { storyOf } from "../src/story";
import { addEvaluation, evaluatorDatabase } from "./database";

const says = (text: string, more: object = {}) =>
  ({ kind: "writing", id: "writing", at: 5, seconds: null, turn: 1, text, ...more }) as Moment;
const TRIAL = { id: "t1", test: "a" } as Trial;

it("saves only what changed, one after the other, and goes on when that fails", async () => {
  const saved: (string | null)[][] = [];
  const errors: unknown[] = [];
  const story = storyOf(
    {
      tell: async (_, moments) => {
        saved.push(
          [...moments].map(([id, one]) => (one?.kind === "writing" ? one.text : one && id)),
        );
        if (saved.length === 1) throw new Error("Not now");
        return true;
      },
    },
    TRIAL,
    (error) => errors.push(error),
  );
  story.show(says("It"));
  story.show(says("It costs"));
  story.show(says("It costs 5"));
  await story.told();
  story.show(says("It costs 5"));
  story.drop("nothing");
  story.drop("writing");
  await story.told();
  // What came while the first was saved goes together.
  expect(saved).toEqual([["It"], ["It costs 5"], [null]]);
  expect(errors).toHaveLength(1);
});

it.skipIf(!hasTestDatabase)("is kept in order, until its chat begins anew", async (test) => {
  const database = await evaluatorDatabase(test);
  const { pool, store } = database;
  await addEvaluation(database, ["a"]);
  const trial = (await store.claim(null))!;
  const kept = async () => {
    const { rows } = await pool.query<{ moment: { id: string; text: string } }>(
      "SELECT moment FROM moments ORDER BY at,position",
    );
    return rows.map(({ moment }) => [moment.id, moment.text]);
  };
  const story = storyOf(store, trial, (error) => {
    throw error;
  });
  story.show(says("second", { id: "b", at: 2 }), says("fir\0st", { id: "a", at: 1 }), says("gone"));
  await story.told();
  story.show(says("changed", { id: "b", at: 2 }));
  story.drop("writing");
  await story.told();
  expect(await kept()).toEqual([
    ["a", "first"],
    ["b", "changed"],
  ]);
  // Whoever lost the test chat has nothing to say any more.
  expect(await store.tell({ ...trial, claim: randomUUID() }, new Map([["c", says("late")]]))).toBe(
    false,
  );
  expect(await kept()).toHaveLength(2);
  await store.begin(trial);
  expect(await kept()).toEqual([]);
});

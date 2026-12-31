import type { Evidence } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import { TrialStore, type Held, type Trial } from "../src/store";
import { addEvaluation, evaluatorDatabase } from "./database";

const done = (more: Partial<Held> = {}): Held => ({
  result: "passed",
  breach: false,
  checks: [],
  errors: [],
  evidence: null,
  version: "v1",
  roles: null,
  seconds: 3,
  tokens: { input: 10, output: 5, cached: 2 },
  ...more,
});
const missed = done({ result: "behavior" });
const next = async (store: TrialStore): Promise<Trial> => (await store.claim(null))!;
/** Ends a short one, as the runner does. */
async function finish(store: TrialStore, trial: Trial, held: Held) {
  await store.held(trial, held);
  return store.finish(trial, { more: true });
}

describe.skipIf(!hasTestDatabase)("the test chats in line", () => {
  it("are handed out one by one, and each to one runner", async (test) => {
    const database = await evaluatorDatabase(test);
    const { store } = database;
    const evaluation = await addEvaluation(database, ["a", "b"]);
    const claimed = await Promise.all([1, 2, 3].map(() => store.claim("abc")));
    const [first, second, ...more] = claimed.filter((trial) => trial !== null);
    expect([first?.test, second?.test].sort()).toEqual(["a", "b"]);
    expect(more).toEqual([]);
    expect(first).toMatchObject({ evaluation, attempts: 1 });
    expect(await store.open()).toBe(true);
    await finish(store, first!, done());
    // What it was given is not its own any more.
    expect(await finish(store, first!, done())).toBe(false);
    expect(await store.renew(first!)).toBe(false);
    await finish(store, second!, done());
    expect(await store.open()).toBe(false);
    expect(await store.dueIn()).toBeNull();
  });

  it("get another try only after a miss, until it is clear", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a"]);
    await finish(store, await next(store), missed);
    await finish(store, await next(store), done());
    await finish(store, await next(store), done());
    expect(await store.claim(null)).toBeNull();
    const { rows } = await pool.query("SELECT repeat,result FROM trials ORDER BY repeat");
    expect(rows).toEqual([
      { repeat: 1, result: "behavior" },
      { repeat: 2, result: "passed" },
      { repeat: 3, result: "passed" },
    ]);
  });

  it("get no other try after something that never may happen", async (test) => {
    const database = await evaluatorDatabase(test);
    await addEvaluation(database, ["a"]);
    await finish(database.store, await next(database.store), done({ ...missed, breach: true }));
    expect(await database.store.open()).toBe(false);
  });

  it("wait before another attempt, and take one that was dropped", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a"]);
    await store.putBack(await next(store), { seconds: 60, reason: "provider", lost: 7 });
    expect(await store.claim(null)).toBeNull();
    expect(await store.dueIn()).toBeGreaterThan(50_000);
    await pool.query("UPDATE trials SET due_at=now()");
    expect(await next(store)).toMatchObject({ attempts: 2 });
    // Its runner is gone without a word.
    await pool.query("UPDATE trials SET lease_until=now()-interval '1 second'");
    const again = await next(store);
    expect(again).toMatchObject({ attempts: 3 });
    await store.putBack(again, { counts: false });
    expect(await next(store)).toMatchObject({ attempts: 3 });
  });

  it("stay where they are once the provider lets nobody in", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a", "b"]);
    await store.putBack(await next(store), { counts: false, reason: "provider", pause: "limit" });
    expect(await store.claim(null)).toBeNull();
    expect(await store.open()).toBe(false);
    const { rows } = await pool.query("SELECT stopped_because FROM evaluations");
    expect(rows).toEqual([{ stopped_because: "limit" }]);
  });

  it("are given up when someone stops their evaluation", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a"]);
    const trial = await next(store);
    expect(await store.renew(trial)).toBe(true);
    await pool.query("UPDATE evaluations SET stopped_at=now(),stopped_because='person'");
    expect(await store.renew(trial)).toBe(false);
  });

  it("of a terminal are its own, until somebody lets them go on elsewhere", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store: anyone } = database;
    const [mine, other] = [
      await addEvaluation(database, ["a", "b", "c"]),
      await addEvaluation(database, ["d"]),
    ];
    await pool.query("UPDATE evaluations SET held_until=now()+interval '1 minute' WHERE id=$1", [
      mine,
    ]);
    const terminal = new TrialStore(pool, mine);
    expect((await next(terminal)).test).toBe("a");
    expect((await next(anyone)).test).toBe("d");
    expect(await anyone.claim(null)).toBeNull();
    expect(await terminal.keep()).toBe(true);
    // The admin app takes it over, and the terminal starts no more of it.
    await pool.query("UPDATE evaluations SET held_until=NULL WHERE id=$1", [mine]);
    expect(await terminal.keep()).toBe(false);
    expect(await terminal.claim(null)).toBeNull();
    expect(await terminal.open()).toBe(false);
    expect((await next(anyone)).evaluation).toBe(mine);
    expect(other).not.toBe(mine);
  });

  it("can end without a result", async (test) => {
    const database = await evaluatorDatabase(test);
    await addEvaluation(database, ["a"]);
    await database.store.fail(await next(database.store), "unknown_model", 4);
    const { rows } = await database.pool.query("SELECT status,reason,result FROM trials");
    expect(rows).toEqual([{ status: "failed", reason: "unknown_model", result: null }]);
    expect(await database.store.open()).toBe(false);
  });

  it("keep a chat that is over while its judge does not answer", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a"]);
    const evidence = { turns: [], calls: [] } as unknown as Evidence;
    const person = { input: 3, output: 1, cached: 0 };
    const first = await next(store);
    expect(first.evidence).toBeNull();
    await store.held(first, done({ evidence, roles: "r1", person }));
    await store.judged(first, { input: 100, output: 10, cached: 50 });
    await store.putBack(first, { reason: "provider" });
    // The next one only has to grade it.
    const second = await next(store);
    expect(second).toMatchObject({ evidence, judge: "test:judge", attempts: 2 });
    await store.judged(second, { input: 100, output: 10, cached: 50 });
    const grade = { verdict: "missed" as const, because: "No", quotes: ["Hi"] };
    await store.finish(second, { grades: [{ ...grade, requirement: "R", quality: "truth" }] });
    const { rows } = await pool.query(
      `SELECT status,recast,person_input_tokens AS person,judge_input_tokens AS judge,lost_tokens AS lost
       FROM trials`,
    );
    expect(rows).toEqual([{ status: "done", recast: 0, person: 3, judge: 200, lost: 0 }]);
    const grades = await pool.query("SELECT requirement,verdict,quotes,ruling FROM grades");
    expect(grades.rows).toEqual([
      { requirement: "R", verdict: "missed", quotes: ["Hi"], ruling: null },
    ]);
  });

  it("are held anew when the chat was no good, and what that cost is not forgotten", async (test) => {
    const database = await evaluatorDatabase(test);
    const { pool, store } = database;
    await addEvaluation(database, ["a"]);
    const first = await next(store);
    const evidence = { turns: [], calls: [] } as unknown as Evidence;
    await store.held(first, done({ evidence, person: { input: 3, output: 1, cached: 0 } }));
    await store.judged(first, { input: 100, output: 10, cached: 50 });
    await store.putBack(first, { reason: "person", anew: true });
    expect(await next(store)).toMatchObject({ evidence: null, attempts: 2 });
    const { rows } = await pool.query(
      "SELECT recast,result,input_tokens AS input,lost_tokens AS lost FROM trials",
    );
    expect(rows).toEqual([{ recast: 1, result: null, input: 0, lost: 15 + 4 + 110 }]);
  });
});

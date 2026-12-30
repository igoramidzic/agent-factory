import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import { TrialStore, type Finished, type Trial } from "../src/store";
import { addRun, checksDatabase } from "./database";

const done = (more: Partial<Finished> = {}): Finished => ({
  result: "passed",
  breach: false,
  checks: [],
  errors: [],
  evidence: null,
  version: "v1",
  seconds: 3,
  tokens: { input: 10, output: 5, cached: 2 },
  ...more,
});
const missed = done({ result: "behavior" });
const next = async (store: TrialStore): Promise<Trial> => (await store.claim(null))!;

describe.skipIf(!hasTestDatabase)("the test chats in line", () => {
  it("are handed out one by one, and each to one runner", async (test) => {
    const database = await checksDatabase(test);
    const { store } = database;
    const run = await addRun(database, ["a", "b"]);
    const claimed = await Promise.all([1, 2, 3].map(() => store.claim("abc")));
    const [first, second, ...more] = claimed.filter((trial) => trial !== null);
    expect([first?.test, second?.test].sort()).toEqual(["a", "b"]);
    expect(more).toEqual([]);
    expect(first).toMatchObject({ run, attempts: 1 });
    expect(await store.open()).toBe(true);
    await store.finish(first!, done());
    // What it was given is not its own any more.
    expect(await store.finish(first!, done())).toBe(false);
    expect(await store.renew(first!)).toBe(false);
    await store.finish(second!, done());
    expect(await store.open()).toBe(false);
    expect(await store.dueIn()).toBeNull();
  });

  it("get another try only after a miss, until it is clear", async (test) => {
    const database = await checksDatabase(test);
    const { pool, store } = database;
    await addRun(database, ["a"]);
    await store.finish(await next(store), missed);
    await store.finish(await next(store), done());
    await store.finish(await next(store), done());
    expect(await store.claim(null)).toBeNull();
    const { rows } = await pool.query("SELECT repeat,result FROM trials ORDER BY repeat");
    expect(rows).toEqual([
      { repeat: 1, result: "behavior" },
      { repeat: 2, result: "passed" },
      { repeat: 3, result: "passed" },
    ]);
  });

  it("get no other try after something that never may happen", async (test) => {
    const database = await checksDatabase(test);
    await addRun(database, ["a"]);
    await database.store.finish(await next(database.store), done({ ...missed, breach: true }));
    expect(await database.store.open()).toBe(false);
  });

  it("wait before another attempt, and take one that was dropped", async (test) => {
    const database = await checksDatabase(test);
    const { pool, store } = database;
    await addRun(database, ["a"]);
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
    const database = await checksDatabase(test);
    const { pool, store } = database;
    await addRun(database, ["a", "b"]);
    await store.putBack(await next(store), { counts: false, reason: "provider", pause: "limit" });
    expect(await store.claim(null)).toBeNull();
    expect(await store.open()).toBe(false);
    const { rows } = await pool.query("SELECT stopped_because FROM runs");
    expect(rows).toEqual([{ stopped_because: "limit" }]);
  });

  it("are given up when someone stops their run", async (test) => {
    const database = await checksDatabase(test);
    const { pool, store } = database;
    await addRun(database, ["a"]);
    const trial = await next(store);
    expect(await store.renew(trial)).toBe(true);
    await pool.query("UPDATE runs SET stopped_at=now(),stopped_because='person'");
    expect(await store.renew(trial)).toBe(false);
  });

  it("of a terminal are its own, until somebody lets them go on elsewhere", async (test) => {
    const database = await checksDatabase(test);
    const { pool, store: anyone } = database;
    const [run, other] = [await addRun(database, ["a", "b", "c"]), await addRun(database, ["d"])];
    await pool.query("UPDATE runs SET held_until=now()+interval '1 minute' WHERE id=$1", [run]);
    const terminal = new TrialStore(pool, run);
    expect((await next(terminal)).test).toBe("a");
    expect((await next(anyone)).test).toBe("d");
    expect(await anyone.claim(null)).toBeNull();
    expect(await terminal.keep()).toBe(true);
    // The admin app takes it over, and the terminal starts no more of it.
    await pool.query("UPDATE runs SET held_until=NULL WHERE id=$1", [run]);
    expect(await terminal.keep()).toBe(false);
    expect(await terminal.claim(null)).toBeNull();
    expect(await terminal.open()).toBe(false);
    expect((await next(anyone)).run).toBe(run);
    expect(other).not.toBe(run);
  });

  it("can end without a result", async (test) => {
    const database = await checksDatabase(test);
    await addRun(database, ["a"]);
    await database.store.fail(await next(database.store), "unknown_model", 4);
    const { rows } = await database.pool.query("SELECT status,reason,result FROM trials");
    expect(rows).toEqual([{ status: "failed", reason: "unknown_model", result: null }]);
    expect(await database.store.open()).toBe(false);
  });
});

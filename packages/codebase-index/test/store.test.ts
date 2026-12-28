import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import type { IndexStore, RunCounts } from "../src";
import { content, fill, indexDatabase, listed } from "../src/testing";

const sha = (letter: string) => letter.repeat(40);
const counts = (more: Partial<RunCounts> = {}): RunCounts => ({
  listed: 0,
  read: 0,
  failed: 0,
  removed: 0,
  summarized: 0,
  problem: null,
  ...more,
});
const slugs = async (store: IndexStore, version = 1) => {
  const found = [];
  for (let next = await store.claim(version); next; next = await store.claim(version))
    found.push(next.slug);
  return found;
};

describe.skipIf(!hasTestDatabase)("what waits to be read", () => {
  it("is what is new, what has another commit and what an older analysis read", async () => {
    const { store } = await indexDatabase();
    await store.saveListed([
      listed("pay/limits"),
      listed("pay/empty", { branch: null, head: null }),
    ]);
    const claimed = (await store.claim(1))!;
    expect(claimed).toMatchObject({ slug: "pay/limits", head: sha("a"), sha: null, version: null });
    expect(await store.claim(1)).toBeNull();
    // Git can be a commit further than the list was.
    expect(await store.save(claimed, { sha: sha("b"), version: 1 }, content({}))).toBe(true);
    expect(await store.claim(1)).toBeNull();

    await store.saveListed([listed("pay/limits", { head: sha("b") })]);
    const again = (await store.claim(1))!;
    expect(again).toMatchObject({ head: sha("b"), sha: sha("b"), version: 1 });
    await store.keep(again);
    expect(await store.claim(1)).toBeNull();
    expect(await store.claim(2)).toMatchObject({ slug: "pay/limits", version: 1 });
  });

  it("belongs to one reader, until that one gives no sign of life", async () => {
    const { pool, store } = await indexDatabase();
    await store.saveListed([listed("pay/limits")]);
    const [first, second] = await Promise.all([store.claim(1), store.claim(1)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const lost = (first ?? second)!;
    expect(await store.renew(lost)).toBe(true);
    await pool.query("UPDATE repositories SET lease_until=now()-interval '1 second'");
    const taken = (await store.claim(1))!;
    expect(taken.id).toBe(lost.id);
    // Whoever comes back late changes nothing.
    expect(await store.renew(lost)).toBe(false);
    const late = content({ "Late.java": { names: ["Late"] } });
    expect(await store.save(lost, { sha: sha("c"), version: 1 }, late)).toBe(false);
    await store.fail(lost, "late");
    expect(await store.save(taken, { sha: sha("a"), version: 1 }, content({}))).toBe(true);
    const { rows } = await pool.query("SELECT sha,failure FROM repositories");
    expect(rows).toEqual([{ sha: sha("a"), failure: null }]);
    expect((await pool.query("SELECT FROM files")).rowCount).toBe(0);
  });

  it("is tried three times and then in another night, after those that were tried less", async () => {
    const { pool, store } = await indexDatabase();
    await store.saveListed([listed("pay/broken"), listed("pay/limits")]);
    const broken = (await store.claim(1))!;
    await store.fail(broken, "no access");
    const order = [];
    for (let next = await store.claim(1); next; next = await store.claim(1)) {
      order.push(next.slug);
      if (next.slug === "pay/broken") await store.fail(next, "no access");
      else await store.save(next, { sha: next.head, version: 1 }, content({}));
    }
    expect(order).toEqual(["pay/limits", "pay/broken", "pay/broken"]);
    const { rows } = await pool.query("SELECT failure FROM repositories WHERE failure IS NOT NULL");
    expect(rows).toEqual([{ failure: "no access" }]);
    await pool.query("UPDATE repositories SET attempted_at=now()-interval '13 hours'");
    expect(await slugs(store)).toEqual(["pay/broken"]);
  });

  it("comes after the others in the next night when it could not be read in the last", async () => {
    const { pool, store } = await indexDatabase();
    await fill(store, { "pay/broken": null, "pay/limits": content({}) });
    await pool.query("UPDATE repositories SET attempted_at=now()-interval '13 hours'");
    await store.saveListed([
      listed("pay/broken"),
      listed("pay/limits", { head: sha("b") }),
      listed("pay/new"),
    ]);
    expect(await slugs(store)).toEqual(["pay/new", "pay/limits", "pay/broken"]);
  });

  it("counts no attempt when it is handed back", async () => {
    const { store } = await indexDatabase();
    await store.saveListed([listed("pay/limits")]);
    for (let times = 0; times < 5; times++) await store.release((await store.claim(1))!);
    expect(await store.claim(1)).not.toBeNull();
  });
});

describe.skipIf(!hasTestDatabase)("what a host lists", () => {
  it("keeps the rows of a repository that moved", async () => {
    const { pool, store } = await indexDatabase();
    const before = { "pay/limits": content({ "Limits.java": { names: ["Limits"] } }) };
    await fill(store, before, { "pay/limits": { hostId: "7" } });
    await store.saveListed([listed("core/ceilings", { hostId: "7", description: "Moved" })]);
    const { rows } = await pool.query(
      "SELECT slug,description,path,sha FROM repositories JOIN files ON repository_id=id",
    );
    expect(rows).toEqual([
      { slug: "core/ceilings", description: "Moved", path: "Limits.java", sha: sha("a") },
    ]);
  });

  it("is forgotten when it is gone, at that host alone", async () => {
    const { pool, store } = await indexDatabase();
    await fill(
      store,
      { "pay/limits": content({ a: {} }), "pay/old": content({ b: {} }), "me/app": content({}) },
      { "me/app": { provider: "github" } },
    );
    const { at } = await store.startRun();
    await store.saveListed([listed("pay/limits")]);
    expect(await store.removeUnlisted("gitlab", at)).toBe(1);
    const { rows } = await pool.query("SELECT slug FROM repositories ORDER BY slug");
    expect(rows).toEqual([{ slug: "me/app" }, { slug: "pay/limits" }]);
    expect((await pool.query("SELECT path FROM files")).rows).toEqual([{ path: "a" }]);
  });
});

it.skipIf(!hasTestDatabase)("takes in characters that PostgreSQL has no place for", async () => {
  const { pool, store } = await indexDatabase();
  // Half an emoji, as a text has it at its end when it was cut there.
  const facts = { readme: "Caps transfers \ud83d", description: "Limits\0 of \u{1f680} accounts" };
  await fill(store, { "pay/limits": content({}, {}, facts) });
  const { rows } = await pool.query("SELECT facts,failure FROM repositories");
  expect(rows).toEqual([
    {
      facts: { files: 0, readme: "Caps transfers ", description: "Limits of \u{1f680} accounts" },
      failure: null,
    },
  ]);
});

describe.skipIf(!hasTestDatabase)("a summary", () => {
  it("is asked for once each time that a repository was read", async () => {
    const { pool, store, reader } = await indexDatabase();
    const read = content(
      { "src/Limits.java": { names: ["Limits", "check"] }, "src/Test.java": { weight: 0.5 } },
      { provides: ["endpoint /limits/check"], uses: ["package com.acme:common 1.2 @pom.xml:7"] },
      { readme: "Limits of accounts", languages: ["Java"] },
    );
    await fill(
      store,
      { "pay/limits": read },
      { "pay/limits": { description: "Limits", topics: ["pay"] } },
    );
    const material = (await store.claimSummary())!;
    expect(material).toMatchObject({
      slug: "pay/limits",
      description: "Limits",
      topics: ["pay"],
      summaryKey: null,
      facts: { readme: "Limits of accounts", languages: ["Java"] },
      names: [
        { role: "provides", kind: "endpoint", name: "/limits/check" },
        { role: "uses", kind: "package", name: "com.acme:common" },
      ],
      declares: ["Limits"],
    });
    // It is held, and so nobody else's.
    expect(await store.claimSummary()).toBeNull();
    await store.saveSummary(material, { text: "Caps transfers.", key: "1" });
    expect(await store.claimSummary()).toBeNull();

    // Found by its words, also after the host was asked again and after another reading.
    const finds = async (word: string) =>
      (await reader.search(word, [material.id])).hits.map(({ about }) => about);
    expect(await finds("transfer")).toEqual(["Caps transfers."]);
    await store.saveListed([listed("pay/limits", { head: sha("b"), description: "Ceilings" })]);
    await store.save((await store.claim(1))!, { sha: sha("b"), version: 1 }, read);
    for (const word of ["transfer", "ceiling", "account"])
      expect(await finds(word)).toHaveLength(1);
    const next = (await store.claimSummary())!;
    expect(next.summaryKey).toBe("1");
    await store.saveSummary(next);
    expect(await store.claimSummary()).toBeNull();
    const { rows } = await pool.query("SELECT summary,summary_key FROM repositories");
    expect(rows).toEqual([{ summary: "Caps transfers.", summary_key: "1" }]);
  });

  it("that failed waits for a while, so that the others are next", async () => {
    const { pool, store } = await indexDatabase();
    await fill(store, { "pay/a": content({}), "pay/b": content({}) });
    const [a, b] = [(await store.claimSummary())!, (await store.claimSummary())!];
    expect([a.slug, b.slug].sort()).toEqual(["pay/a", "pay/b"]);
    expect(await store.claimSummary()).toBeNull();
    await pool.query("UPDATE repositories SET lease_until=now()-interval '1 second'");
    expect(await store.claimSummary()).not.toBeNull();
  });
});

describe.skipIf(!hasTestDatabase)("the record of a run", () => {
  it("counts up while it runs, and stays as it ended", async () => {
    const { pool, store } = await indexDatabase();
    const { id } = await store.startRun();
    await store.saveListed([listed("pay/a"), listed("pay/b")]);
    expect(await store.saveRun(id, 1, counts({ listed: 2 }), { finished: false })).toBe(2);
    const row = async () => {
      const { rows } = await pool.query<object>(
        "SELECT finished_at IS NOT NULL AS ended,listed,read,waiting,problem FROM runs",
      );
      return rows;
    };
    expect(await row()).toEqual([{ ended: false, listed: 2, read: 0, waiting: 2, problem: null }]);
    await store.save((await store.claim(1))!, { sha: sha("a"), version: 1 }, content({}));
    const end = counts({ listed: 2, read: 1, problem: "stopped" });
    expect(await store.saveRun(id, 1, end, { finished: true })).toBe(1);
    // One that was on its way when the run ended.
    await store.saveRun(id, 1, counts(), { finished: false });
    expect(await row()).toEqual([
      { ended: true, listed: 2, read: 1, waiting: 1, problem: "stopped" },
    ]);
  });

  it("is kept for half a year", async () => {
    const { pool, store } = await indexDatabase();
    await store.startRun();
    await pool.query("UPDATE runs SET started_at=now()-interval '200 days'");
    await store.startRun();
    expect((await pool.query("SELECT FROM runs")).rowCount).toBe(1);
  });
});

it.skipIf(!hasTestDatabase)("holds large repositories, and tidies up", async () => {
  const { pool, store } = await indexDatabase();
  const many = Object.fromEntries(
    Array.from({ length: 1201 }, (_, index) => [`src/File${index}.java`, { names: ["A" + index] }]),
  );
  await fill(store, { "pay/large": content(many) });
  expect((await pool.query("SELECT FROM files")).rowCount).toBe(1201);
  await store.tidy();
});

describe.skipIf(!hasTestDatabase)("an index that is reset", () => {
  const files = { "Limits.java": { names: ["Limits"], text: "ceiling" } };
  const kept = `SELECT slug,read_at IS NOT NULL AS read,sha,facts,summary,attempts,failure,claim
    FROM repositories ORDER BY slug`;

  it("knows its repositories, and nothing of what was read of them", async () => {
    const { pool, store, reader } = await indexDatabase();
    const read = content(files, { provides: ["service limits"] }, { readme: "Caps transfers" });
    await fill(store, { "pay/broken": null, "pay/limits": read });
    const material = (await store.claimSummary())!;
    await store.saveSummary(material, { text: "Guards accounts.", key: "k" });
    const held = (await store.claim(2))!;
    expect(await reader.ready()).toBe(true);

    expect(await store.forgetReadBefore(new Date(Date.now() + 60_000))).toBe(2);
    const nothing = { read: false, sha: null, facts: {}, summary: "", attempts: 0 };
    expect((await pool.query(kept)).rows).toEqual(
      ["pay/broken", "pay/limits"].map((slug) => ({
        slug,
        ...nothing,
        failure: null,
        claim: null,
      })),
    );
    for (const table of ["files", "links"])
      expect((await pool.query(`SELECT FROM ${table}`)).rowCount).toBe(0);
    // They are still found by their own words, and not by what was read.
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE about @@ 'limit')::int AS name,
         count(*) FILTER (WHERE about @@ 'guard | transfer' OR words @@ 'ceil')::int AS read
       FROM repositories`,
    );
    expect(rows).toEqual([{ name: 1, read: 0 }]);
    expect(await reader.ready()).toBe(false);
    // A run that was reading one of them is late.
    expect(await store.save(held, { sha: held.head, version: 2 }, read)).toBe(false);
    expect(await slugs(store, 2)).toEqual(["pay/broken", "pay/limits"]);
  });

  it("keeps what was read since then, so that it can be done twice", async () => {
    const { pool, store } = await indexDatabase();
    await fill(store, { "pay/limits": content(files), "pay/ledger": content(files) });
    await pool.query(
      "UPDATE repositories SET read_at=now()-interval '1 hour' WHERE slug='pay/ledger'",
    );
    const moment = new Date(Date.now() - 60_000);
    expect(await store.forgetReadBefore(moment)).toBe(1);
    const { rows } = await pool.query(
      "SELECT slug FROM files JOIN repositories r ON r.id=repository_id",
    );
    expect(rows).toEqual([{ slug: "pay/limits" }]);
    expect(await store.forgetReadBefore(moment)).toBe(0);
    expect((await pool.query("SELECT FROM files")).rowCount).toBe(1);
  });
});

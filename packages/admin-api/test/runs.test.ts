import { IndexStore } from "@af/codebase-index";
import { content, fill, listed } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CatalogCache, groupsOf } from "../src/codebase-index/catalog";
import { IndexBrowser } from "../src/codebase-index/browser";
import type { LinkedRow } from "../src/codebase-index/repositories";
import type { IndexRun, IndexState } from "../src/codebase-index/runs";
import type { Listed } from "../src/http";
import { adminOn, databaseWith, insert } from "../src/testing";

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

async function setup() {
  const { databaseUrl, pools, close } = await databaseWith("index");
  const admin = adminOn(databaseUrl);
  onTestFinished(async () => {
    await admin.close();
    await close();
  });
  return {
    admin,
    pool: pools.index,
    store: new IndexStore(pools.index),
    state: () => admin.get<IndexState>("/index"),
    /** Runs with their start and end in minutes before now, the newest first. */
    runs: (rows: object[]) => insert(pools.index, "runs", rows),
  };
}
const counts = { listed: 0, read: 0, failed: 0, removed: 0, summarized: 0, problem: null };

describe.skipIf(!hasTestDatabase)("the runs of the index", () => {
  it("are none, and the index is empty, before the first of them", async () => {
    const { admin, state } = await setup();
    expect(await state()).toMatchObject({
      repositories: 0,
      read: 0,
      files: 0,
      waiting: 0,
      failing: 0,
      asOf: null,
      running: null,
      workingOn: [],
      last: null,
    });
    expect(await admin.get("/index/runs")).toEqual({ total: 0, rows: [] });
    expect(await admin.get("/index/repositories")).toEqual({ total: 0, rows: [] });
  });

  it("ended in one of several ways", async () => {
    const { admin, state, runs } = await setup();
    const ended = { started_at: ago(50), seen_at: ago(40), finished_at: ago(40), listed: 9 };
    await runs(
      [
        { ...ended, started_at: ago(500), read: 9, failed: 0, problem: null },
        { ...ended, started_at: ago(400), read: 8, failed: 1, problem: null },
        {
          ...ended,
          started_at: ago(300),
          read: 2,
          failed: 0,
          problem: "acme: GitLab did not list it.",
        },
        { ...ended, started_at: ago(200), problem: "The run was stopped before it was done." },
        // Its process ended without a word.
        { ...ended, started_at: ago(100), finished_at: null, seen_at: ago(90), problem: null },
      ].map((run) => ({ read: 0, failed: 0, ...run })),
    );
    const { total, rows } = await admin.get<Listed<IndexRun>>("/index/runs");
    expect(total).toBe(5);
    expect(rows.map(({ outcome }) => outcome)).toEqual([
      "lost",
      "stopped",
      "partly",
      "partly",
      "done",
    ]);
    expect(await state()).toMatchObject({ running: null, last: { outcome: "lost" } });
    expect(await admin.get("/index/runs?skip=50")).toEqual({ total: 0, rows: [] });
  });

  it("show what the one in progress did so far, before it writes that down", async () => {
    const { pool, store, state } = await setup();
    await store.saveListed([
      listed("acme/old"),
      listed("acme/a"),
      listed("acme/b"),
      listed("acme/c"),
    ]);
    await pool.query("UPDATE repositories SET listed_at=now()-interval '1 day'");
    const run = await store.startRun();
    await store.saveListed([listed("acme/a"), listed("acme/b"), listed("acme/c")]);
    const [first, second] = [(await store.claim(1))!, (await store.claim(1))!];
    await store.save(first, { sha: first.head, version: 1 }, content({ "a.ts": {} }));
    await store.fail(second, "git: not found");
    const third = (await store.claim(1))!;

    const going = await state();
    expect(going).toMatchObject({
      repositories: 4,
      read: 1,
      failing: 1,
      last: null,
      running: { id: run.id, outcome: "running", listed: 3, read: 1, failed: 1, finishedAt: null },
      workingOn: [
        { repository: { slug: third.slug }, doing: "reading", since: expect.any(String) as string },
      ],
    });
    expect(going.running!.waiting).toBe(going.waiting);

    // It is done reading, and sums up what it read.
    await store.release(third);
    await store.claimSummary();
    expect((await state()).workingOn).toMatchObject([
      { repository: { slug: first.slug }, doing: "summary", since: null },
    ]);
    await store.saveRun(
      run.id,
      1,
      { ...counts, listed: 3, read: 1, failed: 1 },
      { finished: true },
    );
    expect(await state()).toMatchObject({
      running: null,
      workingOn: [],
      last: { id: run.id, outcome: "partly", finishedAt: expect.any(String) as string },
    });
  });

  it("say how old the index is", async () => {
    const { store, pool, state, runs } = await setup();
    await store.saveListed([listed("acme/a")]);
    const read = (await store.claim(1))!;
    await store.save(read, { sha: read.head, version: 1 }, content({}));
    // Without a run that says so, the last list does.
    const [row] = (await pool.query<{ at: Date }>("SELECT listed_at AS at FROM repositories")).rows;
    expect((await state()).asOf).toBe(row!.at.toISOString());
    const whole = { started_at: ago(90), finished_at: ago(80), seen_at: ago(80), problem: null };
    // One that could not list everything does not count, and neither does one that goes on.
    await runs([
      whole,
      { ...whole, started_at: ago(30), problem: "acme: GitLab did not list it." },
      { ...whole, started_at: ago(1), finished_at: null, seen_at: ago(0) },
    ]);
    expect((await state()).asOf).toBe(whole.started_at);
  });
});

describe.skipIf(!hasTestDatabase)("what the pages keep of all repositories", () => {
  it("is loaded again once the index has changed, and not before", async () => {
    const { admin, store, pool } = await setup();
    const browser = new IndexBrowser(pool);
    const cache = new CatalogCache(admin.database, browser, 0);
    const slugs = async () =>
      [...(await cache.get()).repositories.values()].map(({ slug }) => slug);
    const read = async (slug: string) => {
      await store.saveListed([listed(slug)]);
      const next = (await store.claim(1))!;
      await store.save(next, { sha: next.head, version: 1 }, content({}));
    };
    await read("acme/a");
    // Several pages that ask at once wait for the same answer.
    const [one, other] = await Promise.all([cache.get(), cache.get()]);
    expect(one).toBe(other);
    expect(await cache.get()).toBe(one);
    await read("acme/b");
    await expect.poll(slugs).toEqual(["acme/a", "acme/b"]);
    await pool.query("UPDATE repositories SET slug='acme/z' WHERE slug='acme/a'");
    await expect.poll(slugs).toEqual(["acme/b", "acme/z"]);
    await pool.query("DELETE FROM repositories WHERE slug='acme/b'");
    await expect.poll(slugs).toEqual(["acme/z"]);
  });

  it("may take longer than what a page asks for, because it is about all of them", async () => {
    const { pool } = await setup();
    // The pool hands out the same connection again.
    const connection = await pool.connect();
    const query = vi.spyOn(connection, "query");
    connection.release();
    const limits = () =>
      query.mock.calls.flatMap(([text]) =>
        [...String(text).matchAll(/statement_timeout=(\d+)/g)].map(([, ms]) => Number(ms)),
      );
    const browser = new IndexBrowser(pool);
    await browser.linked("1", "uses", ["2"], 1);
    await browser.ties();
    expect(limits()).toEqual([8000, 30_000]);
  });

  it("is let go when nobody has asked for a while", async () => {
    const { admin, pool } = await setup();
    const cache = new CatalogCache(admin.database, new IndexBrowser(pool), Infinity);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const first = await cache.get();
    vi.advanceTimersByTime(9 * 60_000);
    expect(await cache.get()).toBe(first);
    vi.advanceTimersByTime(9 * 60_000);
    expect(await cache.get()).toBe(first);
    vi.advanceTimersByTime(11 * 60_000);
    expect(await cache.get()).not.toBe(first);
  });

  it("counts the names of each side, because one can stand for several of the other", async () => {
    const { admin, store, pool } = await setup();
    const check = ["/orders/v1/check", "/eu/orders/v1/check", "/us/orders/v1/check"];
    await fill(store, {
      "acme/orders": content({}, { provides: check.map((path) => `endpoint ${path} GET`) }),
      "acme/common": content({}, { provides: ["package npm:money 2", "package npm:dates 2"] }),
      "acme/shop": content(
        {},
        { uses: [`endpoint ${check[0]} GET`, "package npm:money 1", "package npm:dates 1"] },
      ),
    });
    const linked = async (slug: string, side: string) => {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM repositories WHERE slug=$1",
        [slug],
      );
      const found = await admin.get<Listed<LinkedRow>>(
        `/index/repositories/${rows[0]!.id}/linked?side=${side}`,
      );
      return found.rows.map(({ repository, count }) => [repository.slug, count]);
    };
    // The most names first, as they are counted there.
    expect(await linked("acme/shop", "uses")).toEqual([
      ["acme/common", 2],
      ["acme/orders", 1],
    ]);
    expect(await linked("acme/orders", "usedBy")).toEqual([["acme/shop", 3]]);
  });

  it("has the groups with more than one repository, and not those with all of them", () => {
    expect(groupsOf(["acme/a", "acme/b"])).toEqual([]);
    expect(groupsOf(["acme/pay/a", "Acme/Pay/b", "acme/web/c", "other/d", "alone"])).toEqual([
      { name: "acme", count: 3 },
      { name: "acme/pay", count: 2 },
    ]);
  });

  it("leaves out the smallest groups where there are too many, and not the last ones", () => {
    const small = Array.from({ length: 1200 }, (_, index) => [`a${index}/x`, `a${index}/y`]);
    const groups = groupsOf([...small.flat(), "zebra/a", "zebra/b", "zebra/c"]);
    expect(groups).toHaveLength(1000);
    expect(groups.at(-1)).toEqual({ name: "zebra", count: 3 });
    expect(groups[0]).toEqual({ name: "a0", count: 2 });
  });
});

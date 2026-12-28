import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { Listed } from "../src/http";
import type { Feedback, FindingRow } from "../src/findings";
import type { ReviewDetail, ReviewQueue, ReviewRow, Watched, WatchedProject } from "../src/reviews";
import { adminOn, databaseWith, insert, type Admin } from "../src/testing";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** One moment for all rows, so that the time between two of them is exact. */
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();
const SHA = "a".repeat(40);

const scope = (provider: string, name: string, more: object = {}) => ({
  id: randomUUID(),
  provider,
  name,
  started_at: at(-60 * DAY),
  problem: null,
  // The next look is due in a moment.
  check_at: at(30_000),
  ...more,
});
const scopes = {
  acme: scope("gitlab", "acme"),
  oss: scope("github", "acme-oss/kit"),
  legacy: scope("gitlab", "legacy", { problem: "no_access" }),
  // The settings do not name it any more, so nobody looks there.
  dropped: scope("gitlab", "dropped", { check_at: at(-30 * DAY) }),
};

const request = (number: number, more: object = {}, of = scopes.acme) => ({
  id: randomUUID(),
  scope_id: of.id,
  provider: of.provider,
  author: "sam",
  number,
  project_id: of.name,
  project: of.name + "/shop",
  url: "https://code.test/" + number,
  head_sha: SHA,
  status: "queued",
  reason: null,
  attempts: 0,
  lease_until: null,
  claim: null,
  queued_at: at(-10 * MINUTE),
  due_at: at(-9 * MINUTE),
  closed_at: null,
  reviewed_at: null,
  reviewed_sha: null,
  overview: null,
  omitted: [],
  partial: false,
  good: 0,
  bad: 0,
  started_at: null,
  ended: null,
  feedback_at: at(DAY),
  ...more,
});
const done = (queued: number, seconds: number, more: object = {}) => ({
  status: "done",
  queued_at: at(queued),
  reviewed_at: at(queued + seconds * 1000),
  reviewed_sha: SHA,
  ...more,
});
const running = (lease: number, more: object = {}) => ({
  status: "running",
  claim: randomUUID(),
  lease_until: at(lease),
  attempts: 1,
  ...more,
});
const found = request(11, {
  ...done(-60 * MINUTE, 300, { author: "kim", good: 2, partial: true }),
  overview: "Adds a refund.",
  started_at: at(-57 * MINUTE),
  omitted: [{ path: "pnpm-lock.yaml", why: "kind" }],
});
const merged = request(12, {
  ...done(-3 * DAY, 100, { started_at: at(-3 * DAY + 40_000) }),
  closed_at: at(-2 * DAY),
  ended: "merged",
  feedback_at: null,
});
const requests = [
  request(1, running(60_000, { started_at: at(-6 * MINUTE) })),
  request(2, {
    ...running(-MINUTE, { queued_at: at(-40 * MINUTE), reason: "unreachable", attempts: 2 }),
    started_at: at(-5 * MINUTE),
  }),
  request(3, { queued_at: at(-20 * MINUTE) }),
  request(4, {
    queued_at: at(-30 * MINUTE),
    reviewed_at: at(-DAY * 2),
    reviewed_sha: SHA,
    started_at: at(-DAY * 2 - MINUTE),
  }),
  request(5, { due_at: at(5 * MINUTE), reason: "model", attempts: 1 }),
  request(6, { due_at: at(20_000) }),
  request(7, { queued_at: at(-15 * MINUTE) }, scopes.legacy),
  request(8, { queued_at: at(-14 * MINUTE) }, scopes.dropped),
  // Merged before its turn came.
  request(9, { closed_at: at(-MINUTE) }),
  found,
  merged,
  request(13, { ...done(-2 * DAY, 900) }, scopes.oss),
  request(14, { status: "failed", reason: "model", attempts: 5, due_at: at(-60 * MINUTE) }),
  request(15, { status: "failed", reason: "unknown", closed_at: at(-DAY), due_at: at(-9 * DAY) }),
  request(16, { status: "skipped", reason: "draft", due_at: at(-8 * MINUTE) }),
];

const finding = (of: { id: string }, title: string, more: object = {}) => ({
  id: randomUUID(),
  review_id: of.id,
  position: 0,
  severity: "high",
  state: "open",
  title,
  problem: "It fails.",
  fix: "Check it.",
  path: "src/pay.ts",
  line: 3,
  thread: "1",
  url: "https://code.test/note",
  good: 0,
  bad: 0,
  created_at: at(-50 * MINUTE),
  model: null,
  reviewer: null,
  settled_by: null,
  reactions: {},
  replies: 0,
  solved: null,
  answer: null,
  because: null,
  ...more,
});
const findings = [
  finding(found, "Logs too much", { severity: "low", bad: 2 }),
  finding(found, "Pays twice"),
  finding(found, "Was too slow", { state: "fixed", good: 1 }),
  // It was not posted, so nobody has seen it.
  finding(found, "Unseen", { severity: "medium", thread: null, url: null }),
  finding(merged, "Never settled", { severity: "medium", created_at: at(-3 * DAY) }),
  finding(merged, "Turned down", { state: "dismissed", created_at: at(-3 * DAY), bad: 1 }),
  finding(merged, "Fixed by hand", {
    state: "dismissed",
    settled_by: "person",
    solved: "code",
    created_at: at(-3 * DAY),
  }),
];

describe.skipIf(!hasTestDatabase)("auto review", () => {
  let admin: Admin;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const database = await databaseWith("reviews");
    const { reviews } = database.pools;
    await insert(reviews, "scopes", Object.values(scopes));
    await insert(reviews, "reviews", requests);
    await insert(reviews, "findings", findings);
    admin = adminOn(database.databaseUrl);
    close = async () => {
      await admin.close();
      await database.close();
    };
  });
  afterAll(() => close());

  describe("the queue", () => {
    const queue = () => admin.get<ReviewQueue>("/reviews/queue");

    it("has what is reviewed, then the line in its order, then what waits", async () => {
      const { rows, stages } = await queue();
      expect(rows.map(({ number, stage }) => [number, stage])).toEqual([
        [1, "reviewing"],
        [2, "lost"],
        [4, "ready"],
        [3, "ready"],
        [6, "settling"],
        [5, "retry"],
        [7, "held"],
        [8, "unwatched"],
      ]);
      expect(stages).toEqual({
        reviewing: 1,
        ready: 2,
        lost: 1,
        settling: 1,
        retry: 1,
        held: 1,
        unwatched: 1,
      });
      expect(rows.find(({ number }) => number === 4)!.again).toBe(true);
      expect(rows.find(({ number }) => number === 7)).toMatchObject({
        scope: "legacy",
        scopeProblem: "no_access",
        again: false,
        startedAt: null,
      });
      expect(rows.find(({ number }) => number === 2)).toMatchObject({
        reason: "unreachable",
        attempts: 2,
      });
    });

    it("sums up how it is doing", async () => {
      const { service, failed, day, medianSeconds, reviewSeconds, readySince } = await queue();
      expect(service.running).toBe(true);
      expect(failed).toBe(1);
      expect(day).toEqual({ reviewed: 1, failed: 1, findings: 3 });
      expect(medianSeconds).toBe(300);
      // Of those whose start is known: one took a minute, and the other two.
      expect(reviewSeconds).toBe(90);
      expect(Date.now() - Date.parse(readySince!)).toBeGreaterThan(8 * MINUTE);
    });

    it("tells since when a review goes on, and nothing of one that is over", async () => {
      const { rows } = await queue();
      expect(
        rows.flatMap(({ number, startedAt }) => (startedAt ? [[number, startedAt]] : [])),
      ).toEqual([[1, at(-6 * MINUTE)]]);
    });
  });

  describe("the list of requests", () => {
    const numbers = async (query = "") =>
      (await admin.get<Listed<ReviewRow>>("/reviews" + query)).rows.map(({ number }) => number);

    it("is filtered by what became of them", async () => {
      expect((await numbers()).length).toBe(requests.length);
      expect((await numbers("?filter=findings")).sort()).toEqual([11, 12]);
      expect(await numbers("?filter=clean")).toEqual([13]);
      expect(await numbers("?filter=failed")).toEqual([14, 15]);
      expect(await numbers("?filter=failed&open=true")).toEqual([14]);
      // One of them was merged before its turn.
      expect(await numbers("?filter=skipped")).toEqual([9, 16]);
      expect((await numbers("?filter=waiting")).length).toBe(8);
      expect(await numbers("?text=KIM%2011")).toEqual([11]);
      expect(await numbers("?project=acme-oss/kit/shop")).toEqual([13]);
      expect(await numbers("?skip=50")).toEqual([]);
    });

    it("says of each what is true by now, and not only what is stored", async () => {
      const { rows } = await admin.get<Listed<ReviewRow>>("/reviews");
      const of = (wanted: number) => rows.find(({ number }) => number === wanted)!;
      expect(of(1).status).toBe("running");
      // Its process went away, so it waits for another.
      expect(of(2)).toMatchObject({ status: "queued", reason: "unreachable" });
      expect(of(9)).toMatchObject({ status: "skipped", reason: "closed", closed: true });
      expect(of(15)).toMatchObject({ status: "failed", reason: "unknown", closed: true });
    });

    it("counts what was found and what people made of it", async () => {
      const { rows } = await admin.get<Listed<ReviewRow>>("/reviews?text=11");
      expect(rows).toMatchObject([
        {
          status: "done",
          closed: false,
          seconds: 300,
          fixed: 1,
          dismissed: 0,
          open: { high: 1, medium: 1, low: 1 },
          good: 3,
          bad: 2,
        },
      ]);
    });
  });

  it("shows one request with its findings, the open and worst first", async () => {
    const review = await admin.get<ReviewDetail>("/reviews/" + found.id);
    expect(review).toMatchObject({
      overview: "Adds a refund.",
      partial: true,
      scope: "acme",
      stage: null,
      omitted: [{ path: "pnpm-lock.yaml", why: "kind" }],
      startedAt: at(-57 * MINUTE),
      reviewedAt: at(-55 * MINUTE),
    });
    expect(review.findings.map(({ title, outcome }) => [title, outcome])).toEqual([
      ["Pays twice", "open"],
      ["Unseen", "open"],
      ["Logs too much", "open"],
      ["Was too slow", "fixed"],
    ]);
    expect((await admin.get<ReviewDetail>("/reviews/" + requests[4]!.id)).stage).toBe("retry");
    expect(await admin.ask("/reviews/" + randomUUID())).toMatchObject({
      status: 404,
      body: { message: expect.stringContaining("does not know this request") as string },
    });
  });

  it("shows what it watches, those that it cannot get at first", async () => {
    const { scopes: rows, service } = await admin.get<Watched>("/reviews/watched");
    expect(service.running).toBe(true);
    expect(rows.map(({ name, watched, problem }) => [name, watched, problem])).toEqual([
      ["legacy", true, "no_access"],
      ["acme-oss/kit", true, null],
      ["acme", true, null],
      ["dropped", false, null],
    ]);
    expect(rows[2]).toMatchObject({
      open: 9,
      failed: 1,
      reviewed: 3,
      findings: 6,
    });
    const projects = await admin.get<Listed<WatchedProject>>("/reviews/projects?text=kit");
    expect(projects).toMatchObject({
      total: 1,
      rows: [{ project: "acme-oss/kit/shop", scope: "acme-oss/kit", reviewed: 1, findings: 0 }],
    });
    const within = await admin.get<Listed<WatchedProject>>(
      "/reviews/projects?scope=" + scopes.legacy.id,
    );
    expect(within.rows.map(({ project }) => project)).toEqual(["legacy/shop"]);
  });

  describe("the findings", () => {
    const list = async (query = "") =>
      (await admin.get<Listed<FindingRow>>("/reviews/findings" + query)).rows;
    const titles = async (query: string) => (await list(query)).map(({ title }) => title).sort();

    it("are those that were posted, with what became of each", async () => {
      expect((await list()).map(({ title, outcome }) => [title, outcome]).sort()).toEqual([
        // Somebody resolved it as well, which does not say as much.
        ["Fixed by hand", "fixed"],
        ["Logs too much", "open"],
        // Its request was merged with it.
        ["Never settled", "ignored"],
        ["Pays twice", "open"],
        ["Turned down", "rejected"],
        ["Was too slow", "fixed"],
      ]);
      expect(await titles("?severity=high&outcome=open")).toEqual(["Pays twice"]);
      expect(await titles("?outcome=ignored")).toEqual(["Never settled"]);
      expect(await titles("?text=pays")).toEqual(["Pays twice"]);
      expect((await list("?text=pays"))[0]!.review).toMatchObject({ number: 11, author: "kim" });
    });

    it("can be sorted by what people made of them", async () => {
      const [worst, next, ...rest] = await list("?sort=bad");
      expect([worst!.title, next!.title, rest]).toEqual(["Logs too much", "Turned down", []]);
      expect(await titles("?sort=good")).toEqual(["Was too slow"]);
    });
  });

  it("is only read", async () => {
    for (const area of ["reviews", "index", "chats"] as const)
      await expect(
        admin.database.read(area, (db) => db.query("CREATE TABLE mine (id int)")),
      ).rejects.toThrow("read-only transaction");
  });
});

describe.skipIf(!hasTestDatabase)("auto review that does not store yet what the pages show", () => {
  it("shows all the rest", async () => {
    const { databaseUrl, pools, close } = await databaseWith("reviews");
    const admin = adminOn(databaseUrl);
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    await insert(pools.reviews, "scopes", [scopes.acme]);
    await insert(pools.reviews, "reviews", [requests[0]!, found]);
    await insert(pools.reviews, "findings", findings.slice(0, 3));
    await pools.reviews.query(`ALTER TABLE reviews DROP COLUMN started_at,DROP COLUMN ended,
        DROP COLUMN model;
      ALTER TABLE findings DROP COLUMN model,DROP COLUMN reviewer,DROP COLUMN settled_by,
        DROP COLUMN reactions,DROP COLUMN replies,DROP COLUMN solved,DROP COLUMN answer,
        DROP COLUMN because`);
    expect(await admin.get<ReviewQueue>("/reviews/queue")).toMatchObject({
      rows: [{ number: 1, stage: "reviewing", startedAt: null }],
      medianSeconds: 300,
      reviewSeconds: null,
    });
    expect(await admin.get<ReviewDetail>("/reviews/" + found.id)).toMatchObject({
      number: 11,
      seconds: 300,
      startedAt: null,
      fixed: 1,
      model: null,
      findings: [
        { outcome: "open", model: null, reactions: {}, replies: 0 },
        {},
        { outcome: "fixed" },
      ],
    });
    expect((await admin.get<Listed<ReviewRow>>("/reviews?filter=findings")).total).toBe(1);
    expect((await admin.get<Listed<FindingRow>>("/reviews/findings?outcome=open")).total).toBe(2);
    expect(await admin.get<Feedback>("/reviews/feedback")).toMatchObject({
      waiting: 2,
      segments: { total: 0 },
      models: [],
    });
  });
});

describe.skipIf(!hasTestDatabase)("auto review that never ran", () => {
  it("has empty pages", async () => {
    const { databaseUrl, close } = await databaseWith("reviews");
    const admin = adminOn(databaseUrl);
    onTestFinished(async () => {
      await admin.close();
      await close();
    });
    const queue = await admin.get<ReviewQueue>("/reviews/queue");
    // Not a time: nobody ever looked.
    expect(queue.service).toEqual({ running: false, lookedAt: null, idle: true });
    expect(queue).toMatchObject({ rows: [], readySince: null, medianSeconds: null, failed: 0 });
    expect(await admin.get("/reviews/watched")).toMatchObject({ scopes: [] });
    expect(await admin.get("/reviews")).toEqual({ total: 0, rows: [] });
    expect(await admin.get("/reviews/findings")).toEqual({ total: 0, rows: [], models: [] });
    expect(await admin.get("/reviews/feedback")).toMatchObject({ waiting: 0, rejected: [] });
  });
});

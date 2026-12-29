import { randomUUID } from "node:crypto";
import { hasTestDatabase } from "@af/db/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { ReviewFailures, ReviewUsage } from "../src/review-runs";
import { adminOn, databaseWith, insert, type Admin } from "../src/testing";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();
const SHA = "a".repeat(40);
const MODEL = "test:reviewer";

const scope = {
  id: randomUUID(),
  provider: "gitlab",
  name: "acme",
  started_at: at(-60 * DAY),
  problem: null,
  check_at: at(30_000),
};
const request = (number: number, project: string, author: string | null, more: object = {}) => ({
  id: randomUUID(),
  scope_id: scope.id,
  provider: "gitlab",
  author,
  number,
  project_id: project,
  project: "acme/" + project,
  url: "https://code.test/" + number,
  head_sha: SHA,
  status: "done",
  reason: null,
  attempts: 0,
  queued_at: at(-DAY),
  due_at: at(-DAY),
  closed_at: null,
  reviewed_at: at(-DAY + 5 * MINUTE),
  omitted: [],
  partial: false,
  digests: {},
  good: 0,
  bad: 0,
  model: MODEL,
  ...more,
});
const shop = request(1, "shop", "author-kim", { closed_at: at(-MINUTE) });
const cart = request(2, "shop", "author-sam");
const site = request(3, "site", "author-kim", {
  status: "failed",
  reason: "model",
  reviewed_at: null,
  due_at: at(-2 * DAY),
  closed_at: at(-MINUTE),
});
const draft = request(4, "site", null, {
  status: "skipped",
  reason: "draft",
  reviewed_at: null,
  closed_at: at(-MINUTE),
});
const missed = request(5, "site", null, {
  status: "queued",
  reviewed_at: null,
  closed_at: at(-MINUTE),
});

const finding = (of: { id: string }, severity: string, ms: number, more: object = {}) => ({
  id: randomUUID(),
  review_id: of.id,
  position: 0,
  severity,
  state: "open",
  title: "It fails",
  problem: "It fails.",
  fix: "Check it.",
  path: "src/pay.ts",
  line: 3,
  thread: "1",
  url: null,
  good: 0,
  bad: 0,
  created_at: at(ms),
  reactions: {},
  replies: 0,
  ...more,
});
const findings = [
  finding(shop, "high", -DAY + 5 * MINUTE),
  finding(shop, "low", -DAY + 5 * MINUTE, { position: 1 }),
  finding(cart, "medium", -10 * DAY),
  // Nobody has seen this one.
  finding(cart, "high", -DAY, { position: 1, thread: null }),
];

/** A try that ended so long ago, after its request had waited for some minutes. */
const run = (of: { id: string }, outcome: string, ended: number, more: object = {}) => ({
  id: randomUUID(),
  review_id: of.id,
  outcome,
  reason: null,
  queued_at: at(ended - 5 * MINUTE),
  started_at: at(ended - 3 * MINUTE),
  ended_at: at(ended),
  model: outcome === "unchanged" ? null : MODEL,
  findings: 0,
  input_tokens: 1000,
  cached_tokens: 400,
  output_tokens: 100,
  ...more,
});
const push = { queued_at: at(-DAY - 20 * MINUTE) };
const runs = [
  run(shop, "retried", -DAY - 10 * MINUTE, { reason: "unreachable", ...push }),
  run(shop, "done", -DAY, { findings: 2, ...push }),
  run(shop, "unchanged", -DAY + MINUTE, { input_tokens: 0, cached_tokens: 0, output_tokens: 0 }),
  run(cart, "superseded", -2 * DAY),
  run(cart, "done", -2 * DAY + 10 * MINUTE),
  run(site, "retried", -2 * DAY - MINUTE, { reason: "model" }),
  run(site, "failed", -2 * DAY, { reason: "model" }),
  // The week before.
  run(cart, "done", -10 * DAY, { findings: 1 }),
  run(cart, "failed", -11 * DAY, { reason: "unknown" }),
];

const TIME = "last=7&unit=day&zone=UTC";

describe.skipIf(!hasTestDatabase)("the tries of auto review", () => {
  let admin: Admin;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const database = await databaseWith("reviews");
    const { reviews: pool } = database.pools;
    await insert(pool, "scopes", [scope]);
    await insert(pool, "reviews", [shop, cart, site, draft, missed]);
    await insert(pool, "findings", findings);
    await insert(pool, "runs", runs);
    admin = adminOn(database.databaseUrl);
    close = async () => {
      await admin.close();
      await database.close();
    };
  });
  afterAll(() => close());

  it("say how much is reviewed, also where a later push had another end", async () => {
    const usage = await admin.get<ReviewUsage>("/reviews/usage?" + TIME);
    expect(usage.totals).toEqual({
      found: 1,
      clean: 1,
      unchanged: 1,
      failed: 1,
      findings: { high: 1, medium: 0, low: 1 },
      tokens: { input: 6000, cached: 2400, output: 600 },
      // From the push on, with the try that failed: 5 and 20 minutes.
      time: { half: 12.5 * MINUTE, most: expect.any(Number) as number },
      requests: 3,
      repositories: 2,
      people: 2,
    });
    expect(usage.before).toMatchObject({
      found: 1,
      failed: 1,
      findings: { high: 0, medium: 1, low: 0 },
      requests: 1,
    });
    expect(usage.periods.length).toBe(7);
    expect(usage.periods.reduce((sum, { found, clean }) => sum + found + clean, 0)).toBe(2);
    expect(usage.periods.at(-1)!.tokens).toBeNull();
  });

  it("say which requests were reviewed before they were merged, and why the others were not", async () => {
    const { covered, repositories, models } = await admin.get<ReviewUsage>(
      "/reviews/usage?" + TIME,
    );
    expect(covered).toEqual([
      { what: "closed", requests: 1 },
      { what: "draft", requests: 1 },
      { what: "failed", requests: 1 },
      { what: "reviewed", requests: 1 },
    ]);
    expect(repositories).toEqual({
      total: 2,
      rows: [
        {
          provider: "gitlab",
          project: "acme/shop",
          requests: 2,
          reviews: 3,
          failed: 0,
          findings: 2,
        },
        {
          provider: "gitlab",
          project: "acme/site",
          requests: 1,
          reviews: 0,
          failed: 1,
          findings: 0,
        },
      ],
    });
    expect(models).toMatchObject([{ model: MODEL, reviews: 2, failed: 1, findings: 2 }]);
  });

  it("say what failed, what came right on another try and what it cost", async () => {
    const failures = await admin.get<ReviewFailures>("/reviews/failures?" + TIME);
    expect(failures.totals).toEqual({ done: 2, recovered: 1, failed: 1, superseded: 1 });
    expect(failures.before).toEqual({ done: 1, recovered: 0, failed: 1, superseded: 0 });
    expect(
      failures.reasons.map(({ reason, count, gaveUp, repositories }) => [
        reason,
        count,
        gaveUp,
        repositories,
      ]),
    ).toEqual([
      ["model", 2, 1, 1],
      ["unreachable", 1, 0, 1],
    ]);
    expect(failures.reasons[0]!.periods.reduce((sum, count) => sum + count, 0)).toBe(2);
    expect(failures.repositories).toEqual({
      total: 1,
      rows: [{ provider: "gitlab", project: "acme/site", failed: 1, reviews: 0 }],
    });
    // The two tries that failed for good or not, and the one that a push cut short, of six.
    expect(failures.tokens).toEqual({ all: 6600, lost: 4400 });
    expect(failures.latest).toMatchObject([
      { id: site.id, number: 3, reason: "model", since: false },
    ]);
  });

  it("only count people, and name nobody in the numbers", async () => {
    expect(JSON.stringify(await admin.get("/reviews/usage?" + TIME))).not.toContain("author-");
  });
});

describe.skipIf(!hasTestDatabase)("auto review from before it kept its tries", () => {
  it("still shows how the latest review of each request ended", async () => {
    const database = await databaseWith("reviews");
    const { reviews: pool } = database.pools;
    await insert(pool, "scopes", [scope]);
    await insert(pool, "reviews", [shop, cart, site, draft, missed]);
    await insert(pool, "findings", findings);
    await pool.query("DROP TABLE runs");
    const admin = adminOn(database.databaseUrl);
    onTestFinished(async () => {
      await admin.close();
      await database.close();
    });
    expect(await admin.get("/reviews/usage?" + TIME)).toMatchObject({
      totals: { found: 1, clean: 1, unchanged: 0, failed: 1, requests: 3, tokens: null },
    });
    expect(await admin.get("/reviews/failures?" + TIME)).toMatchObject({
      totals: { done: 2, recovered: 0, failed: 1, superseded: 0 },
      reasons: [{ reason: "model", count: 1, gaveUp: 1 }],
      tokens: null,
    });
  });

  it("has empty pages when nothing was reviewed", async () => {
    const database = await databaseWith("reviews");
    const admin = adminOn(database.databaseUrl);
    onTestFinished(async () => {
      await admin.close();
      await database.close();
    });
    expect(await admin.get("/reviews/usage")).toMatchObject({
      totals: { found: 0, tokens: null, time: { half: null } },
      covered: [],
      repositories: { total: 0 },
    });
    expect(await admin.get("/reviews/failures")).toMatchObject({ reasons: [], latest: [] });
  });
});

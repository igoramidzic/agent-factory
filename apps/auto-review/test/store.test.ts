import { readFile } from "node:fs/promises";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import type { ChangedRequest } from "../src/host";
import {
  newTally,
  type FoundByReview,
  type PlacedFinding,
  type ThreadFeedback,
} from "../src/store";
import { reviewDatabase } from "./database";

const request = (number: number, changes: Partial<ChangedRequest> = {}): ChangedRequest => ({
  projectId: "5",
  project: "acme/site",
  number,
  url: "https://code.test/" + number,
  author: "sam",
  createdAt: new Date(Date.now() + 60_000).toISOString(),
  headSha: "a".repeat(40),
  open: true,
  draft: false,
  outside: false,
  ...changes,
});
const next = { headSha: "b".repeat(40) };

/** What an operator is told to run in one section of the docs. */
async function documentedSql(heading: string) {
  const docs = await readFile(new URL("../../../docs/auto-review.md", import.meta.url), "utf8");
  const section = docs.split(`# ${heading}\n`)[1]!.split(/^#+ /m)[0]!;
  return [...section.matchAll(/```sql\n([^]*?)```/g)].map(([, sql]) => sql!);
}

const place = {
  diff: { base: "c".repeat(40), start: "c".repeat(40), head: "a".repeat(40) },
  line: { oldPath: "src/pay.ts", newPath: "src/pay.ts", old: null, new: 3 },
  replaces: { from: 2, to: 4 },
};
const finding = (title: string, changes: Partial<PlacedFinding> = {}): PlacedFinding => ({
  severity: "high",
  title,
  problem: "It fails.",
  fix: "Check it.",
  path: "src/pay.ts",
  line: 3,
  place,
  replacement: { from: 2, to: 4, text: "check();" },
  ...changes,
});
const found = (changes: Partial<FoundByReview> = {}): FoundByReview => ({
  overview: "Retries failed charges.",
  omitted: [{ path: "pnpm-lock.yaml", why: "kind" }],
  partial: true,
  digests: { "src/pay.ts": "0123456789abcdef" },
  findings: [finding("Loses money"), finding("Logs too much", { severity: "low", place: null })],
  settled: [],
  model: "test:reviewer",
  reviewer: "0123456789ab",
  ...changes,
});
/** What people made of the comment in one thread. */
const thread = (id: string, changes: Partial<ThreadFeedback> = {}): ThreadFeedback => ({
  id,
  resolved: false,
  replies: 0,
  good: 0,
  bad: 0,
  reactions: {},
  ...changes,
});
const OPEN = { ended: null, headSha: "a".repeat(40) };
const NOTHING = { good: 0, bad: 0 };

async function setup() {
  const { store: reviews, pool, cleanup } = await reviewDatabase();
  const acme = { provider: "gitlab" as const, name: "acme" };
  const scopes = await reviews.open([acme]);
  /** Looks now, whenever it is due. */
  const look = async (requests: ChangedRequest[], ids = scopes) => {
    await pool.query("UPDATE scopes SET check_at=now()");
    const piece = (await reviews.claimLook(ids))!;
    return reviews.observe(piece, requests, { since: new Date(), seconds: 60 });
  };
  const due = () =>
    pool.query(
      "UPDATE reviews SET due_at=now(),feedback_at=CASE WHEN reviewed_at IS NOT NULL THEN now() END",
    );
  /** The next review, whatever it still waits for. */
  const claim = async () => {
    await due();
    return reviews.claimReview(scopes);
  };
  const states = async () => {
    const { rows } = await pool.query<{ number: number; status: string; reason: string | null }>(
      "SELECT number,status,reason FROM reviews WHERE closed_at IS NULL ORDER BY number",
    );
    return rows.map(({ number, status, reason }) => [number, status, reason]);
  };
  return { pool, cleanup, reviews, acme, scopes, look, due, claim, states };
}

describe.skipIf(!hasTestDatabase)("the queue and its findings", () => {
  it("puts each new request and commit in line", async () => {
    const { cleanup, reviews, scopes, look, claim, states } = await setup();
    try {
      const old = { createdAt: "2020-01-01T00:00:00Z" };
      await look([
        request(1, old),
        request(2, { ...old, draft: true }),
        request(3, { outside: true }),
        request(4),
        // Nobody asked for a review while this one was open.
        request(5, { open: false }),
      ]);
      expect(await states()).toEqual([
        [1, "queued", null],
        [2, "skipped", "draft"],
        [3, "skipped", "fork"],
        [4, "queued", null],
      ]);
      // Another push may follow at once, and nothing changes until the next look.
      expect(await reviews.claimReview(scopes)).toBeNull();
      expect(await reviews.claimLook(scopes)).toBeNull();

      const first = (await claim())!;
      expect(first).toMatchObject({
        number: 1,
        provider: "gitlab",
        project: "acme/site",
        attempts: 1,
        reviewedSha: null,
        // It was open before, so its commit has to be newer than that.
        pushedAfter: expect.any(Date) as Date,
      });
      expect((await claim())!).toMatchObject({ number: 4, pushedAfter: null });
      expect(await claim()).toBeNull();
      await reviews.stop(first, "skipped", "old");
      await look([request(1, old), request(2, old)]);
      expect(await states()).toMatchObject([
        [1, "skipped", "old"],
        [2, "queued", null],
        [3, "skipped", "fork"],
        [4, "running", null],
      ]);
      // A draft counts from when it was ready, and every later commit does.
      expect(await claim()).toMatchObject({ number: 2, pushedAfter: null });
      await look([request(1, { ...old, ...next, project: "acme/moved" })]);
      expect(await claim()).toMatchObject({ number: 1, pushedAfter: null, project: "acme/moved" });
    } finally {
      await cleanup();
    }
  });

  it("keeps a request's place in line when it is pushed to again", async () => {
    const { cleanup, look, claim } = await setup();
    try {
      await look([request(1)]);
      await look([request(2)]);
      await look([request(1, next)]);
      expect(await claim()).toMatchObject({ number: 1, headSha: next.headSha });
      // Once its turn has come, a new commit lines up behind the others.
      await look([request(1)]);
      expect(await claim()).toMatchObject({ number: 2 });
      expect(await claim()).toMatchObject({ number: 1 });
    } finally {
      await cleanup();
    }
  });

  it("hands each review to one service only", async () => {
    const { cleanup, reviews, scopes, look, due } = await setup();
    try {
      const numbers = Array.from({ length: 12 }, (_, index) => index + 1);
      await look(numbers.map((number) => request(number)));
      await due();
      const runs = await Promise.all([...numbers, 13].map(() => reviews.claimReview(scopes)));
      const taken = runs.flatMap((run) => (run ? [run.number] : []));
      expect(taken.sort((a, b) => a - b)).toEqual(numbers);
    } finally {
      await cleanup();
    }
  });

  it("gives up a review as soon as a newer commit is there, or its request is closed", async () => {
    const { cleanup, reviews, look, claim, states } = await setup();
    try {
      await look([request(1)]);
      const run = (await claim())!;
      expect(await reviews.renew(run)).toBe(true);
      // Someone commented.
      await look([request(1)]);
      expect(await reviews.renew(run)).toBe(true);
      await look([request(1, next)]);
      expect(await reviews.renew(run)).toBe(false);
      expect(await reviews.keep(run, found())).toBe(false);
      expect(await reviews.finish(run, "9", newTally("test:reviewer"))).toBe(false);
      expect(await reviews.stop(run, "failed", "model")).toBe(false);
      expect(await reviews.findings(run.id)).toEqual([]);
      expect(await states()).toEqual([[1, "queued", null]]);

      const again = (await claim())!;
      await look([request(1, { ...next, open: false })]);
      expect(await reviews.renew(again)).toBe(false);
      expect(await claim()).toBeNull();
      // Opened again, it still gets the review it was in line for.
      await look([request(1, next)]);
      expect(await claim()).toMatchObject({ number: 1 });
    } finally {
      await cleanup();
    }
  });

  it("keeps findings before they are posted, and what became of each", async () => {
    const { cleanup, pool, reviews, scopes, look, claim } = await setup();
    try {
      await look([request(1)]);
      const run = (await claim())!;
      expect(await reviews.keep(run, found())).toBe(true);

      // The process went away. Whoever takes over goes on with what was found.
      await pool.query("UPDATE reviews SET lease_until=now()");
      const again = (await reviews.claimReview(scopes))!;
      expect(again).toMatchObject({
        attempts: 2,
        foundSha: run.headSha,
        overview: "Retries failed charges.",
      });
      expect(await reviews.renew(run)).toBe(false);
      const [first, second] = await reviews.findings(run.id);
      expect(first).toMatchObject({
        title: "Loses money",
        state: "open",
        place,
        replacement: { from: 2, to: 4, text: "check();" },
        thread: null,
      });
      expect(second).toMatchObject({ title: "Logs too much", place: null });
      const posted = { thread: "t1", url: "https://code.test/n1" };
      expect(await reviews.posted(again, first!.id, posted)).toBe(true);
      expect(await reviews.finish(again, "77", newTally("test:reviewer"))).toBe(true);

      await look([request(1, next)]);
      const later = (await claim())!;
      expect(later).toMatchObject({
        reviewedSha: run.headSha,
        summaryNote: "77",
        digests: { "src/pay.ts": "0123456789abcdef" },
        partial: true,
        attempts: 1,
      });
      // The one that was never posted goes, and the review looks for it again.
      await reviews.keep(
        later,
        found({ findings: [finding("New")], settled: [{ id: first!.id, state: "fixed" }] }),
      );
      expect((await reviews.findings(run.id)).map(({ title, state }) => [title, state])).toEqual([
        ["Loses money", "fixed"],
        ["New", "open"],
      ]);
    } finally {
      await cleanup();
    }
  });

  it("goes by what people do with a thread", async () => {
    const { cleanup, reviews, look, claim } = await setup();
    try {
      await look([request(1)]);
      const run = (await claim())!;
      await reviews.keep(run, found());
      const [one, two] = await reviews.findings(run.id);
      await reviews.posted(run, one!.id, { thread: "t1", url: null });
      await reviews.posted(run, two!.id, { thread: "t2", url: null });
      const threads = async (...resolved: [boolean, boolean]) => {
        await reviews.readThreads(run.id, [
          { id: "t1", resolved: resolved[0] },
          { id: "t2", resolved: resolved[1] },
          { id: "of someone else", resolved: true },
        ]);
        return (await reviews.findings(run.id)).map(({ state }) => state);
      };
      expect(await threads(false, false)).toEqual(["open", "open"]);
      expect(await threads(true, false)).toEqual(["dismissed", "open"]);
      expect(await threads(false, false)).toEqual(["open", "open"]);
      // The reviewer settled it. That its thread is still open says nothing new.
      await reviews.keep(run, found({ findings: [], settled: [{ id: one!.id, state: "fixed" }] }));
      expect(await threads(false, false)).toEqual(["fixed", "open"]);
      await reviews.posted(run, one!.id, { resolved: true });
      expect(await threads(true, false)).toEqual(["fixed", "open"]);
      expect(await threads(false, false)).toEqual(["open", "open"]);
    } finally {
      await cleanup();
    }
  });

  it("tries a failed review again, and holds all of them while there is a problem", async () => {
    const { cleanup, pool, reviews, scopes, look, claim, states } = await setup();
    try {
      await look([request(1)]);
      const first = (await claim())!;
      await reviews.stop(first, "failed", "unreachable", { seconds: 60 });
      expect(await states()).toEqual([[1, "queued", "unreachable"]]);
      expect(await reviews.claimReview(scopes)).toBeNull();
      const second = (await claim())!;
      expect(second.attempts).toBe(2);
      // Handed back when the process stops, which is no fault of the review.
      await reviews.stop(second, "failed", "unknown", { seconds: 0, counts: false });
      const third = (await reviews.claimReview(scopes))!;
      expect(third.attempts).toBe(2);
      await reviews.stop(third, "failed", "model");
      expect(await states()).toEqual([[1, "failed", "model"]]);
      expect(await claim()).toBeNull();

      await look([request(1, next)]);
      await pool.query("UPDATE scopes SET check_at=now()");
      const stale = (await reviews.claimLook(scopes))!;
      expect(await reviews.giveUp(stale, "unreachable", 0)).toBe(true);
      expect(await claim()).toBeNull();
      expect(await reviews.giveUp((await reviews.claimLook(scopes))!, "unreachable", 0)).toBe(
        false,
      );
      // Stopped halfway, a look says nothing new about the problem.
      expect(await reviews.giveUp((await reviews.claimLook(scopes))!, null, 0)).toBe(false);
      expect(await claim()).toBeNull();
      expect(await reviews.observe(stale, [], { since: new Date(), seconds: 60 })).toBe(false);
      await look([]);
      expect(await claim()).toMatchObject({ number: 1 });
    } finally {
      await cleanup();
    }
  });

  it("knows when the next review may start", async () => {
    const { cleanup, pool, reviews, scopes, look, claim } = await setup();
    try {
      expect(await reviews.reviewDueIn(scopes)).toBeNull();
      await look([request(1), request(2)]);
      const wait = (await reviews.reviewDueIn(scopes))!;
      expect(wait).toBeGreaterThan(2_000);
      expect(wait).toBeLessThanOrEqual(5_000);
      expect(await reviews.reviewDueIn([])).toBeNull();
      await pool.query("UPDATE reviews SET due_at=now()-interval '1 second' WHERE number=2");
      expect(await reviews.reviewDueIn(scopes)).toBeLessThan(0);
      // Nothing starts where the host cannot be reached.
      await pool.query("UPDATE scopes SET problem='unreachable'");
      expect(await reviews.reviewDueIn(scopes)).toBeNull();
      await pool.query("UPDATE scopes SET problem=NULL");
      await claim();
      await claim();
      expect(await reviews.reviewDueIn(scopes)).toBeNull();
    } finally {
      await cleanup();
    }
  });

  it("knows when the next look is due, and looks past what someone else is at", async () => {
    const { cleanup, pool, reviews, scopes, look } = await setup();
    try {
      await look([request(1)]);
      const wait = (await reviews.lookDueIn(scopes))!;
      expect(wait).toBeGreaterThan(50_000);
      expect(wait).toBeLessThanOrEqual(60_000);
      expect(await reviews.lookDueIn([])).toBeNull();
      await pool.query("UPDATE scopes SET check_at=now()");
      await reviews.claimLook(scopes);
      expect(await reviews.lookDueIn(scopes)).toBeGreaterThan(200_000);
    } finally {
      await cleanup();
    }
  });

  it("writes nothing about a request that is listed again as it was", async () => {
    const { cleanup, pool, look } = await setup();
    const version = async () =>
      (await pool.query<{ xmin: string }>("SELECT xmin::text FROM reviews")).rows[0]!.xmin;
    try {
      await look([request(1)]);
      const before = await version();
      await look([request(1)]);
      expect(await version()).toBe(before);
      await look([request(1, { project: "acme/shop", author: null })]);
      expect(await version()).not.toBe(before);
    } finally {
      await cleanup();
    }
  });

  it("remembers when the latest try of a review began", async () => {
    const { cleanup, pool, reviews, look, claim } = await setup();
    const minutes = async () => {
      const { rows } = await pool.query<{ ago: number | null }>(
        "SELECT round(extract(epoch FROM now()-started_at)/60)::int AS ago FROM reviews",
      );
      return rows[0]!.ago;
    };
    try {
      await look([request(1)]);
      expect(await minutes()).toBeNull();
      const first = (await claim())!;
      expect(await minutes()).toBe(0);
      await pool.query("UPDATE reviews SET started_at=now()-interval '10 minutes'");
      // It goes on, and says so again and again.
      expect(await reviews.renew(first)).toBe(true);
      expect(await minutes()).toBe(10);
      await reviews.stop(first, "failed", "model", { seconds: 60 });
      expect(await minutes()).toBe(10);
      const second = (await claim())!;
      expect(await minutes()).toBe(0);
      await reviews.finish(second, null, newTally("test:reviewer"));
      expect(await minutes()).toBe(0);
    } finally {
      await cleanup();
    }
  });

  it("keeps every try, whatever becomes of its request", async () => {
    const { cleanup, pool, reviews, look, claim } = await setup();
    const runs = async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT outcome,reason,model,findings,input_tokens AS input,cached_tokens AS cached,
           output_tokens AS output,queued_at<=started_at AND started_at<=ended_at AS ordered
         FROM runs ORDER BY ended_at`,
      );
      return rows;
    };
    const tally = {
      ...newTally("test:reviewer"),
      usage: { inputTokens: 900, outputTokens: 40, cachedInputTokens: 500 },
    };
    const used = { model: "test:reviewer", input: 900, cached: 500, output: 40, ordered: true };
    try {
      await look([request(1)]);
      await reviews.stop((await claim())!, "failed", "model", { seconds: 60 }, tally);
      await reviews.stop((await claim())!, "failed", "unreachable", undefined, tally);
      await look([request(1, next)]);
      const cut = (await claim())!;
      await look([request(1, { headSha: "c".repeat(40) })]);
      // It is over for its holder, who can only say so.
      expect(await reviews.finish(cut, null, tally)).toBe(false);
      await reviews.record(cut, "superseded", tally);
      await reviews.finish((await claim())!, null, { ...tally, findings: 2 });
      await look([request(1, { headSha: "d".repeat(40) })]);
      await reviews.finish((await claim())!, null, {
        ...newTally("test:reviewer"),
        unchanged: true,
      });
      expect(await runs()).toEqual([
        { ...used, outcome: "retried", reason: "model", findings: 0 },
        { ...used, outcome: "failed", reason: "unreachable", findings: 0 },
        { ...used, outcome: "superseded", reason: null, findings: 0 },
        { ...used, outcome: "done", reason: null, findings: 2 },
        {
          outcome: "unchanged",
          reason: null,
          model: null,
          findings: 0,
          input: 0,
          cached: 0,
          output: 0,
          ordered: true,
        },
      ]);
    } finally {
      await cleanup();
    }
  });

  it("takes over what is known of the time before it kept every try", async () => {
    const { cleanup, pool, reviews, look, claim } = await setup();
    try {
      await look([request(1), request(2), request(3)]);
      const first = (await claim())!;
      await reviews.keep(first, found());
      for (const [index, { id }] of (await reviews.findings(first.id)).entries())
        await reviews.posted(first, id, { thread: "t" + index, url: null });
      await reviews.finish(first, null, newTally("test:reviewer"));
      await reviews.stop((await claim())!, "failed", "model");
      await pool.query("DELETE FROM runs");
      const file = new URL("../migrations/0007_runs.sql", import.meta.url);
      await pool.query("INSERT" + (await readFile(file, "utf8")).split("\nINSERT")[1]!);
      const { rows } = await pool.query(
        `SELECT outcome,reason,model,findings,input_tokens AS input,ended_at IS NOT NULL AS over
         FROM runs ORDER BY outcome`,
      );
      expect(rows).toEqual([
        {
          outcome: "done",
          reason: null,
          model: "test:reviewer",
          findings: 2,
          input: null,
          over: true,
        },
        { outcome: "failed", reason: "model", model: null, findings: 0, input: null, over: true },
      ]);
    } finally {
      await cleanup();
    }
  });

  it("goes only by what the settings name now, and starts afresh after a long pause", async () => {
    const { cleanup, pool, reviews, acme, scopes, look, due } = await setup();
    try {
      await look([request(1)]);
      const other = await reviews.open([{ provider: "gitlab", name: "other" }]);
      expect(await reviews.claimLook(other)).toMatchObject({ name: "other" });
      await due();
      expect(await reviews.claimReview(other)).toBeNull();
      expect(await reviews.claimFeedback(other)).toBeNull();
      expect(await reviews.claimLook([])).toBeNull();
      const since = async () => {
        await pool.query("UPDATE scopes SET check_at=now()");
        const piece = (await reviews.claimLook(await reviews.open([acme])))!;
        expect(piece.name).toBe("acme");
        return Date.now() - piece.since.getTime();
      };
      const day = 24 * 60 * 60_000;
      const paused = (days: number) =>
        pool.query(
          "UPDATE scopes SET started_at=now()-interval '9 days',changed_since=now()-make_interval(days => $1)",
          [days],
        );
      await paused(2);
      expect(await since()).toBeGreaterThan(day);
      await paused(4);
      expect(await since()).toBeLessThan(day);
      expect(await reviews.open([acme])).toEqual(scopes);
    } finally {
      await cleanup();
    }
  });

  it("can be handed to another database user, with all its tables", async () => {
    const { cleanup, pool } = await setup();
    const db = await pool.connect();
    try {
      const [handover] = await documentedSql("Run it beside the chats");
      // Users belong to the whole server, so this one is never committed.
      await db.query("BEGIN");
      await db.query("CREATE ROLE af_test_handover");
      await db.query(handover!.replaceAll("<new user>", "af_test_handover"));
      const { rows } = await db.query(
        `SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname='auto_review'
         UNION SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname='auto_review'`,
      );
      expect(rows).toEqual([{ owner: "af_test_handover" }]);
    } finally {
      await db.query("ROLLBACK");
      db.release();
      await cleanup();
    }
  });

  it("reads reactions after a review, and until a week after its request was closed", async () => {
    const { cleanup, pool, reviews, scopes, look, claim, due } = await setup();
    try {
      await look([request(1)]);
      const run = (await claim())!;
      await reviews.keep(run, found());
      const [one, two] = await reviews.findings(run.id);
      await reviews.posted(run, one!.id, { thread: "t1", url: "https://code.test/n1" });
      await reviews.posted(run, two!.id, { thread: "t2", url: null });
      await reviews.finish(run, "77", newTally("test:reviewer"));
      expect(await reviews.claimFeedback(scopes)).toBeNull();
      await due();
      const piece = (await reviews.claimFeedback(scopes))!;
      expect(piece).toMatchObject({ project: "acme/site", number: 1, summaryNote: "77" });
      expect(await reviews.claimFeedback(scopes)).toBeNull();
      const threads = [
        thread("t1", { bad: 2, reactions: { thumbsdown: 2, eyes: 1 } }),
        thread("t2", { resolved: true, good: 1, reactions: { thumbsup: 1 } }),
      ];
      const summary = { good: 3, bad: 0 };
      // Nothing is settled while the request is open.
      expect(await reviews.saveFeedback(piece, OPEN, summary, threads)).toMatchObject({
        findings: [],
      });
      const { rows: given } = await pool.query(
        "SELECT reactions,settled_by,solved FROM findings ORDER BY position",
      );
      expect(given).toEqual([
        { reactions: { thumbsdown: 2, eyes: 1 }, settled_by: null, solved: null },
        { reactions: { thumbsup: 1 }, settled_by: "person", solved: null },
      ]);
      expect((await reviews.findings(run.id)).map(({ state }) => state)).toEqual([
        "open",
        "dismissed",
      ]);

      const [trend, poor, line] = await documentedSql("See whether it helps");
      expect((await pool.query(trend!)).rows).toEqual([]);
      expect((await pool.query(poor!)).rows).toMatchObject([
        { project: "acme/site", title: "Loses money", bad: 2, url: "https://code.test/n1" },
      ]);
      expect((await pool.query(line!)).rows).toEqual([]);
      await look([request(2)]);
      await due();
      expect((await pool.query(line!)).rows).toMatchObject([{ status: "queued", requests: "1" }]);

      // A review came in between, so what was read is of before it.
      await due();
      const late = (await reviews.claimFeedback(scopes))!;
      await look([request(1, next)]);
      await pool.query("UPDATE reviews SET status='failed' WHERE number=2");
      const second = (await claim())!;
      expect(await reviews.saveFeedback(late, OPEN, NOTHING, [])).toBeNull();
      expect(await reviews.settle(late, [])).toBe(false);
      await reviews.finish(second, "77", newTally("test:reviewer"));
      expect(await reviews.saveFeedback(late, OPEN, NOTHING, [])).toBeNull();

      await look([request(1, { ...next, open: false })]);
      await pool.query(
        "UPDATE reviews SET closed_at=now()-interval '8 days',feedback_at=now() WHERE number=1",
      );
      const last = (await reviews.claimFeedback(scopes))!;
      const closed = { ended: "closed" as const, headSha: null };
      expect(await reviews.saveFeedback(last, closed, { good: 0, bad: 1 }, [])).toMatchObject({
        findings: [],
      });
      const { rows } = await pool.query("SELECT feedback_at,bad FROM reviews WHERE number=1");
      expect(rows).toEqual([{ feedback_at: null, bad: 1 }]);
      await pool.query("UPDATE reviews SET closed_at=now()-interval '181 days'");
      await look([]);
      expect((await pool.query("SELECT 1 FROM findings")).rows).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  it("knows what became of a merged finding, or that somebody has to look", async () => {
    const { cleanup, pool, reviews, scopes, look, claim, due } = await setup();
    try {
      await look([request(1)]);
      const run = (await claim())!;
      const titles = ["Fixed", "Taken back", "Untouched", "Answered", "Resolved"];
      await reviews.keep(run, found({ findings: titles.map((title) => finding(title)) }));
      const ids: string[] = [];
      for (const [index, { id }] of (await reviews.findings(run.id)).entries()) {
        ids.push(id);
        await reviews.posted(run, id, { thread: `t${index}`, url: null });
      }
      await reviews.finish(run, "77", newTally("test:reviewer"));
      /** Reads what the threads have now. */
      const read = async (threads: ThreadFeedback[], headSha: string | null = next.headSha) => {
        await due();
        const piece = (await reviews.claimFeedback(scopes))!;
        const left = (await reviews.saveFeedback(
          piece,
          { ended: "merged", headSha },
          NOTHING,
          threads,
        ))!;
        return { piece, left: left.findings.map(({ title, untouched }) => [title, untouched]) };
      };
      // A person resolves one, and a review of the next commit settles two.
      await reviews.readThreads(run.id, [{ id: "t4", resolved: true }]);
      await look([request(1, next)]);
      const second = (await claim())!;
      await reviews.keep(
        second,
        found({
          findings: [],
          settled: [
            { id: ids[0]!, state: "fixed" },
            { id: ids[1]!, state: "dismissed" },
          ],
        }),
      );
      await reviews.finish(second, "77", newTally("test:reviewer"));
      await look([request(1, { ...next, open: false })]);

      const threads = [
        thread("t0", { resolved: true }),
        thread("t1", { resolved: true, replies: 1 }),
        thread("t2"),
        thread("t3", { replies: 1 }),
        thread("t4", { resolved: true }),
      ];
      const { piece, left } = await read(threads);
      // Whether somebody fixed what they resolved, only the code can tell.
      expect(left).toEqual([
        ["Answered", true],
        ["Resolved", false],
      ]);
      const because = "Zero is refused before.";
      expect(
        await reviews.settle(piece, [
          { id: ids[3]!, solved: "no", answer: "wrong", because },
          { id: ids[4]!, solved: "code", answer: null, because: null },
        ]),
      ).toBe(true);
      const settled = async () =>
        (
          await pool.query<Record<string, unknown>>(
            "SELECT title,settled_by,solved,answer,because FROM findings ORDER BY position",
          )
        ).rows.map(Object.values);
      expect(await settled()).toEqual([
        ["Fixed", "review", null, null, null],
        ["Taken back", "review", null, null, null],
        ["Untouched", null, "no", null, null],
        ["Answered", null, "no", "wrong", because],
        ["Resolved", "person", "code", null, null],
      ]);
      const [trend] = await documentedSql("See whether it helps");
      expect((await pool.query(trend!)).rows).toMatchObject([
        { findings: "5", fixed: "2", turned_down: "2" },
      ]);

      // Nothing new was said, and then something was.
      expect((await read(threads)).left).toEqual([]);
      threads[3]!.replies = 2;
      expect((await read(threads)).left).toEqual([["Answered", true]]);
      expect((await settled())[3]).toEqual(["Answered", null, null, null, null]);
      // The next look starts over with one that was opened again.
      await reviews.readThreads(run.id, [{ id: "t0", resolved: false }]);
      expect((await settled())[0]).toEqual(["Fixed", null, null, null, null]);
      expect((await read([], null)).left).toEqual(
        [
          ["Answered", true],
          ["Fixed", false],
        ].reverse(),
      );
      const { rows } = await pool.query("SELECT ended,final_sha FROM reviews");
      expect(rows).toEqual([{ ended: "merged", final_sha: next.headSha }]);
    } finally {
      await cleanup();
    }
  });
});

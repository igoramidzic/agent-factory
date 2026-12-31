import { hasTestDatabase } from "@af/db/testing";
import { reviewCases } from "@af/review-cases";
import { describe, expect, it } from "vitest";
import type { ComparisonAnswer, GradedFinding, Listed, ReportAnswer } from "../src";
import { adminWith, insert } from "../src/testing";
import { BIG, evaluationWith, settingsRow, SMALL, type TrialRow } from "./trials";

const USUAL = reviewCases().filter(({ size, group }) => size === null && group === "standard");
const WITH_BUGS = USUAL.filter(({ bugs }) => bugs.length).slice(0, 8);
const MANY = 60;

async function setup(tables = true) {
  const { admin, pools } = await adminWith(tables ? ["reviews"] : [], {
    who: () => ({ id: "u1", name: "Ada" }),
  });
  const pool = pools.reviews;
  if (tables) await settingsRow(pool);
  return {
    pool,
    ask: admin.ask,
    get: <T>(path: string) => admin.get<T>(path),
    report: (query = "") => admin.get<ReportAnswer>(`/evaluations/report${query}`),
    comparison: (query = "") => admin.get<ComparisonAnswer>(`/evaluations/comparison${query}`),
  };
}

/** Reviews of the same pull requests that found all of their bugs, unless they say something else. */
const reviews = (more: TrialRow = {}, but: (index: number) => TrialRow = () => ({})): TrialRow[] =>
  WITH_BUGS.map((test, index) => ({
    model: "test:small",
    test,
    found: test.bugs.length,
    ...more,
    ...but(index),
  }));

describe.skipIf(!hasTestDatabase)("the report on an evaluation", () => {
  it("is about the newest one that is over, or any other", async () => {
    const { pool, report, ask } = await setup();
    const older = await evaluationWith(pool, reviews(), { created: -3 * MANY });
    const last = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), {
      created: -2 * MANY,
      token_limit: 1_000_000,
    });
    const running = await evaluationWith(pool, [{ model: "test:small", status: "queued" }]);
    const answer = await report();
    expect(answer.evaluations.map(({ id }) => id)).toEqual([running.id, last.id, older.id]);
    expect(answer.report).toMatchObject({
      evaluation: {
        id: last.id,
        model: "test:small",
        effort: "low",
        judge: "judge",
        instructions: { reviewer: ["r2"], judge: ["j1"] },
        cases: 8,
        repeats: 1,
        tokenLimit: 1_000_000,
      },
      result: { reviews: 8, score: { value: 100 } },
      inUse: { model: "test:small", effort: "low" },
      missed: [],
      people: null,
    });
    // Who ran it is nobody's business in a document that others get.
    expect(JSON.stringify(answer)).not.toContain("Ada");
    expect((await report(`?of=${older.id}`)).report!.evaluation.id).toBe(older.id);
    // There is nothing to say of one without a review.
    expect((await report(`?of=${running.id}`)).report).toBeNull();
    expect((await ask("/evaluations/report?of=some")).status).toBe(400);
  });

  it("names the bugs that were missed, the gravest first, and whether others found them", async () => {
    const { pool, report } = await setup();
    // Another one found them all, but for the last pull request, which was another one then.
    await evaluationWith(
      pool,
      reviews({ model: "test:large" }, (index) => (index === 7 ? { version: "older" } : {})),
      { created: -2 * MANY },
    );
    await evaluationWith(pool, reviews({ found: 0 }));
    const { missed } = (await report()).report!;
    const order = ["high", "medium", "low"];
    const grave = missed.map(({ bug }) => order.indexOf(bug.severity));
    expect(grave).toEqual(grave.toSorted());
    expect(missed).toHaveLength(WITH_BUGS.flatMap(({ bugs }) => bugs).length);
    for (const { caseId, foundElsewhere, tries } of missed)
      expect([caseId, foundElsewhere, tries]).toEqual([caseId, caseId !== WITH_BUGS[7]!.id, 1]);
    const [first] = missed;
    expect(first).toMatchObject({
      title: USUAL.find(({ id }) => id === first!.caseId)!.request.title,
      group: "standard",
    });
  });

  it("tells what the model did not manage from what was not its doing", async () => {
    const { pool, report } = await setup();
    await evaluationWith(pool, [
      ...reviews({}, (index) => (index < 2 ? { found: 0, reason: "time" } : {})),
      { model: "test:small", test: USUAL.at(-1)!, status: "failed", reason: "provider" },
      // What only tests how big a change can be has no part in this.
      {
        model: "test:small",
        test: reviewCases().find(({ size }) => size !== null)!,
        status: "failed",
        reason: "provider",
      },
    ]);
    const { shortfalls, obstacles, result } = (await report()).report!;
    expect(shortfalls).toEqual([{ reason: "time", reviews: 2 }]);
    expect(obstacles).toEqual([{ reason: "provider", reviews: 1 }]);
    expect(result).toMatchObject({ reviews: 8, unfinished: 2 });
  });

  it("says how far its grades can be trusted", async () => {
    const { pool, report, get, ask } = await setup();
    const bug = WITH_BUGS[0]!.bugs[0]!.id;
    const known = { known: { bug, because: null }, verdict: "found" as const, bugs: [bug] };
    const judging = (more: TrialRow) =>
      evaluationWith(pool, [{ effort: null, test: WITH_BUGS[0]!, others: [known], ...more }], {
        kind: "judges",
        judge: null,
        created: -10,
      });
    await judging({ model: "test:large", judge_version: "j0" });
    await judging({ model: "test:small" });
    const { id } = await evaluationWith(
      pool,
      reviews({ model: "test:large", repeat: 1 }, (index) =>
        index ? {} : { others: [{ verdict: "unclear" }] },
      ),
      { judge: "test:large" },
    );
    const trust = async () => (await report()).report!.judge;
    const before = await trust();
    // It was only tried while it was told something else, or it was another one.
    expect(before).toMatchObject({ model: "test:large", itself: true, tested: null });
    const size = Math.min(20, WITH_BUGS.flatMap(({ bugs }) => bugs).length);
    expect(before.sample).toEqual({ size, of: 0, count: 0 });

    const sample = (query: string) =>
      get<Listed<GradedFinding>>(`/evaluations/findings?filter=sample${query}`);
    const { rows, total } = await sample("");
    expect([total, rows.length]).toEqual([size, size]);
    expect(rows.every(({ verdict }) => verdict !== "unclear")).toBe(true);
    expect((await sample(`&evaluation=${id}`)).rows).toEqual(rows);
    const [first, second] = rows;
    const { verdict, bugs } = first!;
    await ask(`/evaluations/findings/${first!.id}`, { verdict, bugs, because: "" });
    await ask(`/evaluations/findings/${second!.id}`, { verdict: "false", bugs: [], because: "" });
    expect((await trust()).sample).toEqual({ size, of: 2, count: 1 });

    await judging({ model: "test:large" });
    expect((await trust()).tested).toMatchObject({ model: "test:large", right: { count: 1 } });
  });

  it("tells how people took real findings, and what was not tried", async () => {
    const { pool, report } = await setup();
    await evaluationWith(pool, reviews());
    const [scope, review] = [crypto.randomUUID(), crypto.randomUUID()];
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await insert(pool, "scopes", [
      { id: scope, provider: "gitlab", name: "acme", started_at: daysAgo(9), check_at: daysAgo(0) },
    ]);
    await insert(pool, "reviews", [
      {
        id: review,
        scope_id: scope,
        provider: "gitlab",
        project_id: "1",
        project: "acme/shop",
        number: 7,
        url: "https://code.test/7",
        head_sha: "a".repeat(40),
        status: "done",
        queued_at: daysAgo(4),
        due_at: daysAgo(4),
        ended: "merged",
        closed_at: daysAgo(3),
        good: 0,
        bad: 0,
      },
    ]);
    await insert(
      pool,
      "findings",
      [{ state: "fixed" }, { state: "open", answer: "wrong" }].map((more, position) => ({
        id: crypto.randomUUID(),
        review_id: review,
        position,
        severity: "high",
        title: "It is wrong",
        problem: "It is.",
        fix: "Do.",
        path: "a.ts",
        line: 1,
        thread: String(position),
        good: 0,
        bad: 0,
        reactions: {},
        replies: 0,
        solved: "no",
        answer: null,
        created_at: daysAgo(4),
        ...more,
      })),
    );
    const { people, covered, languages } = (await report()).report!;
    expect(people).toMatchObject({
      weeks: 12,
      tally: { findings: 2, requests: 1, fixed: 1, rejected: 1 },
      objections: [{ objection: "wrong", findings: 1 }],
    });
    expect(covered[0]).toEqual({
      group: "standard",
      cases: 8,
      of: USUAL.filter(({ group }) => group === "standard").length,
      bugs: WITH_BUGS.flatMap(({ bugs }) => bugs).length,
      clean: 0,
    });
    expect(languages).toEqual(
      [...new Set(WITH_BUGS.map(({ codebase }) => codebase.language))].sort(),
    );
  });

  it("tells what ever larger changes said, which give no score", async () => {
    const { pool, report } = await setup();
    await evaluationWith(
      pool,
      [SMALL, BIG].map((test) => ({ test, found: test.bugs.length })),
    );
    const { result, covered, larger } = (await report()).report!;
    expect([result.score, result.sizes.length]).toEqual([null, 2]);
    expect(covered.every(({ cases }) => cases === 0)).toBe(true);
    expect(larger).toEqual({
      cases: 2,
      of: reviewCases().filter(({ size }) => size !== null).length,
      bugs: SMALL.bugs.length + BIG.bugs.length,
      clean: 0,
    });
  });

  it("is not there before the first evaluation", async () => {
    const { report } = await setup();
    expect(await report()).toEqual({ evaluations: [], report: null });
    const without = await setup(false);
    expect(await without.report()).toEqual({ evaluations: [], report: null });
  });
});

describe.skipIf(!hasTestDatabase)("two evaluations side by side", () => {
  const told = (pool: Parameters<typeof insert>[0]) =>
    insert(pool, "instructions", [
      { version: "r1", kind: "reviewer", parts: [{ kind: "prompt", name: "Task", text: "Look." }] },
      { version: "r2", kind: "reviewer", parts: [{ kind: "prompt", name: "Task", text: "Seek." }] },
    ]);

  it("are the newest one and the one that it can be compared with best", async () => {
    const { pool, comparison } = await setup();
    await told(pool);
    const base = await evaluationWith(pool, reviews({ reviewer_version: "r1" }), {
      created: -6 * MANY,
    });
    // Ever larger changes alone, few of the same, another judge, or not over: they say nothing.
    await evaluationWith(
      pool,
      [SMALL, BIG].map((test) => ({ test })),
      { created: -5 * MANY },
    );
    await evaluationWith(pool, reviews().slice(0, 4), { created: -4 * MANY });
    await evaluationWith(pool, reviews(), { created: -3 * MANY, judge: "another" });
    await evaluationWith(pool, [...reviews(), { status: "queued" }], {
      created: -2 * MANY,
      stopped_at: new Date().toISOString(),
      stopped_because: "person",
    });
    // It could be compared, but the other one has more in common with it.
    await evaluationWith(pool, reviews().slice(0, 6), { created: -1.5 * MANY });
    const next = await evaluationWith(pool, reviews({ reviewer_version: "r2" }));
    const answer = await comparison();
    expect(answer.chosen).toBe(next.id);
    expect(answer.evaluations.map(({ shared }) => shared)).toEqual([8, 6, 8, 8, 4, 0, 8]);
    expect(answer.comparison).toMatchObject({
      base: { id: base.id, instructions: { reviewer: ["r1"] } },
      next: { id: next.id, instructions: { reviewer: ["r2"] } },
      about: "instructions",
      unknown: null,
      cases: { shared: 8, base: 8, next: 8 },
      release: { verdict: "ready", lost: [] },
      checks: [{ state: "met" }, { state: "met" }, { state: "met" }, { state: "met" }],
      results: { base: { reviews: 8 }, next: { reviews: 8 } },
      only: { base: [], next: [] },
      changes: {
        reviewer: [{ name: "Task", change: "changed", lines: { added: 1, removed: 1 } }],
        judge: [],
      },
    });
    expect(JSON.stringify(answer)).not.toContain("Ada");
  });

  it("only count where both have reviewed the same", async () => {
    const { pool, comparison } = await setup();
    const small = await evaluationWith(
      pool,
      // The first of these was another one by then.
      reviews({ found: 0 }, (index) => (index ? {} : { version: "older" })).slice(0, 7),
      { created: -90 },
    );
    const large = await evaluationWith(pool, reviews({ model: "test:large" }));
    const { comparison: one } = await comparison(`?of=${large.id}&with=${small.id}`);
    expect(one).toMatchObject({
      about: "model",
      unknown: null,
      release: null,
      cases: { shared: 6, base: 7, next: 8 },
      lead: { tied: false },
      results: { base: { reviews: 6 }, next: { reviews: 6 } },
    });
    const bugs = WITH_BUGS.slice(1, 7).flatMap(({ bugs }) => bugs);
    expect([one!.only.base.length, one!.only.next.length]).toEqual([0, bugs.length]);
    const order = one!.only.next.map(({ bug }) => ["high", "medium", "low"].indexOf(bug.severity));
    expect(order).toEqual(order.toSorted());
    expect(one!.only.next[0]!.title).toBeTruthy();
    // Whichever of the two somebody begins with, the older one is what the newer one is held against.
    const { chosen, comparison: other } = await comparison(`?of=${small.id}&with=${large.id}`);
    expect(chosen).toBe(small.id);
    expect(other).toEqual(one);
  });

  it("can be any two, even where nothing can be said", async () => {
    const { pool, comparison, ask } = await setup();
    const one = await evaluationWith(pool, reviews(), { created: -90 });
    const other = await evaluationWith(pool, [{ test: SMALL }, { test: BIG }]);
    expect(await comparison()).toMatchObject({ chosen: other.id, comparison: null });
    const { comparison: both } = await comparison(`?of=${other.id}&with=${one.id}`);
    expect(both).toMatchObject({ results: null, checks: [], cases: { shared: 0 } });
    expect(both!.unknown).not.toBeNull();
    // Nor with itself.
    expect((await comparison(`?of=${one.id}&with=${one.id}`)).comparison).toBeNull();
    expect((await ask("/evaluations/comparison?with=some")).status).toBe(400);
  });

  it("go by targets that people set, and by the usual ones before", async () => {
    const { pool, comparison, ask } = await setup();
    await evaluationWith(pool, reviews({ reviewer_version: "r1" }), { created: -90 });
    await evaluationWith(pool, reviews({ reviewer_version: "r2", tokens: [2000, 0, 100] }));
    const now = async () => {
      const { targets, release, changes } = (await comparison()).comparison!;
      // Nobody kept what these were told.
      expect(changes).toEqual({ reviewer: null, judge: [] });
      return { targets, verdict: release!.verdict };
    };
    const usual = { bugs: 0, falseAlarms: 0, failed: 2, tokens: 10 };
    expect(await now()).toEqual({ targets: { ...usual, usual: true }, verdict: "not_ready" });
    const targets = { ...usual, tokens: null };
    expect((await ask("/evaluations/targets", { targets })).status).toBe(200);
    expect(await now()).toEqual({ targets: { ...targets, usual: false }, verdict: "ready" });
    const { rows } = await pool.query("SELECT set_by FROM targets");
    expect(rows).toEqual([{ set_by: "Ada" }]);
    for (const wrong of [{ ...usual, bugs: -1 }, { bugs: 0 }, { ...usual, cost: 5 }])
      expect((await ask("/evaluations/targets", { targets: wrong })).status).toBe(400);
    await ask("/evaluations/targets", { targets: null });
    expect((await now()).targets).toMatchObject({ usual: true });
    // Another version of this app may have had other targets.
    await pool.query(`INSERT INTO targets(value) VALUES('{"speed":1}')`);
    expect((await now()).targets).toEqual({ ...usual, usual: true });
  });

  it("are not there before the first evaluation", async () => {
    const nothing = { evaluations: [], chosen: null, comparison: null };
    expect(await (await setup()).comparison()).toEqual(nothing);
    expect(await (await setup(false)).comparison()).toEqual(nothing);
  });
});

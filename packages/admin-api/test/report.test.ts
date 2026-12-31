import { hasTestDatabase } from "@af/db/testing";
import { reviewCases } from "@af/review-cases";
import { describe, expect, it } from "vitest";
import type { GradedFinding, Listed, ReportAnswer } from "../src";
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
  it("compares it with the newest one before it that had other instructions", async () => {
    const { pool, report } = await setup();
    await insert(pool, "instructions", [
      { version: "r1", kind: "reviewer", parts: [{ kind: "prompt", name: "Task", text: "Look." }] },
      { version: "r2", kind: "reviewer", parts: [{ kind: "prompt", name: "Task", text: "Seek." }] },
    ]);
    const older = await evaluationWith(pool, reviews({ reviewer_version: "r1" }), {
      created: -6 * MANY,
    });
    // Only ever larger changes, few of the same, another model, or not over: they say nothing.
    await evaluationWith(
      pool,
      [SMALL, BIG].map((test) => ({ model: "test:small", test, reviewer_version: "r1" })),
      { created: -5.5 * MANY },
    );
    await evaluationWith(pool, reviews({ reviewer_version: "r1" }).slice(0, 4), {
      created: -5.4 * MANY,
    });
    await evaluationWith(pool, reviews({ reviewer_version: "r1", model: "test:large" }), {
      created: -5 * MANY,
    });
    await evaluationWith(
      pool,
      [...reviews({ reviewer_version: "r1" }), { model: "test:small", status: "queued" }],
      { created: -4 * MANY, stopped_at: new Date().toISOString(), stopped_because: "person" },
    );
    const same = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), {
      created: -3 * MANY,
    });
    const last = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), {
      created: -2 * MANY,
      token_limit: 1_000_000,
    });
    const answer = await report();
    expect(answer.evaluations.map(({ id }) => id).slice(0, 2)).toEqual([last.id, same.id]);
    expect(answer.report).toMatchObject({
      next: {
        id: last.id,
        instructions: { reviewer: ["r2"], judge: ["j1"] },
        models: [{ model: "test:small", effort: "low" }],
        cases: 8,
        repeats: 1,
        tokenLimit: 1_000_000,
      },
      current: { id: older.id, instructions: { reviewer: ["r1"], judge: ["j1"] } },
      release: {
        verdict: "ready",
        contender: { model: "test:small" },
        cases: 8,
        checks: [{ state: "met" }, { state: "met" }, { state: "met" }, { state: "met" }],
      },
      choice: { verdict: "unknown", why: "alone" },
      changes: {
        reviewer: [{ name: "Task", change: "changed", lines: { added: 1, removed: 1 } }],
        judge: [],
      },
      pair: { current: { reviews: 8 }, next: { reviews: 8 } },
      subject: { model: "test:small", effort: "low" },
      missed: [],
      people: null,
    });
    // Who ran it is nobody's business in a document that others get.
    expect(JSON.stringify(answer)).not.toContain("Ada");
  });

  it("is about any other, against any other or none", async () => {
    const { pool, report, ask } = await setup();
    const one = await evaluationWith(pool, reviews({ reviewer_version: "r1" }), { created: -90 });
    const two = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), { created: -60 });
    const three = await evaluationWith(pool, reviews({ reviewer_version: "r2" }), { created: -30 });
    const pairOf = async (query: string) => {
      const { next, current } = (await report(query)).report!;
      return [next.id, current?.id];
    };
    expect(await pairOf("")).toEqual([three.id, one.id]);
    expect(await pairOf(`?of=${two.id}`)).toEqual([two.id, one.id]);
    expect(await pairOf(`?of=${one.id}`)).toEqual([one.id, undefined]);
    expect(await pairOf(`?of=${one.id}&with=${three.id}`)).toEqual([one.id, three.id]);
    expect(await pairOf(`?of=${three.id}&with=none`)).toEqual([three.id, undefined]);
    expect((await report(`?of=${three.id}&with=none`)).report).toMatchObject({
      release: { verdict: "unknown", unknown: "no_current" },
      changes: null,
      pair: null,
    });
    // Nobody kept what these were told.
    expect((await report()).report!.changes).toEqual({ reviewer: null, judge: [] });
    expect((await ask(`/evaluations/report?with=some`)).status).toBe(400);
  });

  it("names the bugs that were missed, the gravest first, and who found them", async () => {
    const { pool, report } = await setup();
    await evaluationWith(pool, [
      ...reviews({ found: 0 }),
      ...reviews({ model: "test:large" }, (index) => (index < 2 ? { found: 0 } : {})),
    ]);
    const { missed, subject, release, choice } = (await report()).report!;
    // The other one is clearly better, so its bugs are what one has to know.
    expect([choice.model?.model, subject?.model]).toEqual(["test:large", "test:large"]);
    expect(release).toMatchObject({ unknown: "no_current", contender: { model: "test:small" } });
    const order = ["high", "medium", "low"];
    const grave = missed.map(({ bug }) => order.indexOf(bug.severity));
    expect(grave).toEqual(grave.toSorted());
    expect(missed).toHaveLength(WITH_BUGS.slice(0, 2).flatMap(({ bugs }) => bugs).length);
    expect(missed.every(({ foundByOthers, tries }) => !foundByOthers && tries === 1)).toBe(true);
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
    const { shortfalls, obstacles, release } = (await report()).report!;
    expect(shortfalls).toEqual([
      { model: "test:small", effort: "low", reason: "time", reviews: 2 },
    ]);
    expect(obstacles).toEqual([{ reason: "provider", reviews: 1 }]);
    expect(release.checks[2]).toMatchObject({ measure: "failed", next: 25, target: 2 });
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
      [
        ...reviews({ model: "test:large" }),
        ...reviews({}, (index) => (index ? {} : { others: [{ verdict: "unclear" }] })),
      ],
      { judge: "test:large" },
    );
    const trust = async () => (await report()).report!.judge;
    const before = await trust();
    // It was only tried while it was told something else, or it was another one.
    expect(before).toMatchObject({ model: "test:large", contestant: true, tested: null });
    const size = Math.min(20, 2 * WITH_BUGS.flatMap(({ bugs }) => bugs).length);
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

  it("goes by targets that people set, and by the usual ones before", async () => {
    const { pool, report, ask } = await setup();
    await evaluationWith(pool, reviews({ reviewer_version: "r1" }), { created: -90 });
    await evaluationWith(pool, reviews({ reviewer_version: "r2", tokens: [2000, 0, 100] }));
    const now = async () => {
      const { targets, release } = (await report()).report!;
      return { targets, verdict: release.verdict };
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
      ["test:small", "test:large"].flatMap((model) =>
        [SMALL, BIG].map((test) => ({ model, test, found: test.bugs.length })),
      ),
    );
    const { choice, results, covered, larger } = (await report()).report!;
    // Two were tried. That is not why nobody can choose one.
    expect(choice).toMatchObject({ verdict: "unknown", why: "sizes", model: null });
    expect(results.map(({ score, sizes }) => [score, sizes.length])).toEqual([
      [null, 2],
      [null, 2],
    ]);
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

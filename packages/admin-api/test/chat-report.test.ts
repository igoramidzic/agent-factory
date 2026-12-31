import { PAIRS, versionOfPair } from "@af/chat-cases";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it } from "vitest";
import type {
  ChatComparisonAnswer,
  ChatGradeRow,
  ChatGrading,
  ChatReportAnswer,
  ChatTrialDetail,
  Listed,
} from "../src";
import {
  evaluationWith,
  evaluatorWith,
  FAST,
  hour,
  LONG,
  missed,
  ROLES,
  SLOW,
  type GradeRow,
  type TrialRow,
} from "./chat-trials";

async function setup(options?: Parameters<typeof evaluatorWith>[0]) {
  const evaluator = await evaluatorWith(options);
  const { admin } = evaluator;
  const path = "/chat-evaluations";
  return {
    ...evaluator,
    report: (query = "") => admin.get<ChatReportAnswer>(`${path}/report${query}`),
    compare: (query = "") => admin.get<ChatComparisonAnswer>(`${path}/comparison${query}`),
    grading: () => admin.get<ChatGrading>(`${path}/grading`),
    grades: (query = "") => admin.get<Listed<ChatGradeRow>>(`${path}/grades${query}`),
    rule: (id: string, verdict: string | null, because = "") =>
      admin.ask(`${path}/grades/${id}`, { verdict, because }),
  };
}

const long = (index: number, verdicts: string[], more: Partial<TrialRow> = {}): TrialRow => ({
  test: LONG[index]!,
  messages: 4,
  seconds: 40,
  grades: verdicts.map((verdict): GradeRow => ({ verdict })),
  ...more,
});
/** The first ones are done right and the others are not. */
const longs = (right: number, of: number, more: Partial<TrialRow> = {}) =>
  Array.from({ length: of }, (_, index) => long(index, [index < right ? "met" : "missed"], more));

const PAIR = PAIRS[0]!;
/** A judge that was tried. `verdicts`: what it says of both chats of the first pair. */
const tried = (
  verdicts: [good: string, bad: string],
  { version = versionOfPair(PAIR), roles = ROLES } = {},
): TrialRow[] =>
  (["good", "bad"] as const).map((side, index) => ({
    test: `${PAIR.id}/${side}`,
    version,
    roles,
    result: (verdicts[index] === "met") === (side === "good") ? "passed" : "behavior",
    grades: [{ verdict: verdicts[index]!, quality: null }],
  }));
const JUDGES = { kind: "judges", model: null, person: null, judge: SLOW };

describe.skipIf(!hasTestDatabase)("the report on an evaluation of the chats", () => {
  it("is not there without one, or while nothing is over", async () => {
    const without = await setup({ tables: false });
    expect(await without.report()).toEqual({ evaluations: [], report: null });
    const { pool, report } = await setup();
    await evaluationWith(pool, [{ test: "thanks", status: "queued" }]);
    const { evaluations, report: none } = await report();
    expect(evaluations).toMatchObject([{ finished: false, chats: { short: 1, long: 0 } }]);
    expect(none).toBeNull();
  });

  it("says what works, and what does not", async () => {
    const { pool, report } = await setup();
    await evaluationWith(pool, [
      { test: "thanks" },
      { test: "read-file", ...missed },
      { test: "read-file", repeat: 2, ...missed },
      { test: "search-code", ...missed },
      { test: "search-code", repeat: 2 },
      { test: "search-code", repeat: 3 },
      { test: "fix-test", status: "failed", reason: "needs" },
    ]);
    const { report: made } = await report();
    expect(made).toMatchObject({
      evaluation: { model: FAST, chats: { short: 4, long: 0 } },
      short: { passed: false, wrong: [{ id: "read-file" }, { id: "search-code" }] },
      long: null,
      judge: null,
      obstacles: [{ reason: "needs", chats: 1 }],
    });
    // One that is not steady works, and one that was left out says nothing.
    expect(made?.short?.areas).toContainEqual({
      id: "code",
      name: expect.any(String) as string,
      count: 1,
      of: 2,
    });
    // Who started it is nobody's business in a report.
    expect(JSON.stringify(made)).not.toContain("startedBy");
  });

  it("sums up long chats, with what they got wrong and how fast they went", async () => {
    const { pool, report } = await setup();
    const check = (problem: string | null) => ({ text: "Opens it", problem, quality: "result" });
    const { trials } = await evaluationWith(
      pool,
      [
        long(0, ["met", "missed"], { checks: [check("Opened nothing")], recast: 2 }),
        long(0, ["met", "met"], { repeat: 2, checks: [check("Opened two")] }),
        long(1, ["met", "unclear"]),
        long(2, [], { status: "failed", reason: "person", result: null }),
      ],
      { tries: 2 },
    );
    const { report: made } = await report();
    expect(made?.long).toMatchObject({
      score: { right: { value: 50 }, met: { count: 4, of: 7 }, unclear: 1 },
      pace: { messages: 4, seconds: 10, tokens: 100 },
      recast: 2,
      rows: [
        { id: LONG[0], state: "broken", right: { count: 0, of: 2 }, met: { count: 3, of: 6 } },
        { id: LONG[1], state: "works", right: { count: 1, of: 1 }, met: { count: 1, of: 1 } },
        { id: LONG[2], state: "unknown", right: { count: 0, of: 0 } },
      ],
      // What went wrong each time comes first, with the last try that shows it.
      missed: [
        { text: "Opens it", by: "test", because: "Opened two", trial: trials[1] },
        { text: "Rule 2", by: "judge", tries: { count: 1, of: 2 }, trial: trials[0] },
      ],
    });
    expect(made).toMatchObject({ short: null, obstacles: [{ reason: "person", chats: 1 }] });
  });

  it("says how far its judge can be trusted", async () => {
    const { pool, report } = await setup();
    await evaluationWith(pool, tried(["met", "met"]), { ...JUDGES, ...hour(3) });
    // Another judge, and one that was told something else, say nothing about this one.
    await evaluationWith(pool, tried(["met", "missed"]), { ...JUDGES, ...hour(2), judge: FAST });
    await evaluationWith(pool, tried(["met", "missed"], { roles: "older" }), {
      ...JUDGES,
      ...hour(1),
    });
    const { id } = await evaluationWith(pool, [
      long(0, ["met", "missed", "unclear"]),
      long(1, [], { grades: [{ verdict: "met", ruling: "met" }] }),
      long(2, [], { grades: [{ verdict: "missed", ruling: "met" }] }),
    ]);
    const { report: made } = await report(`?of=${id}`);
    expect(made?.judge).toMatchObject({
      model: SLOW,
      itself: false,
      tested: { good: { count: 1, of: 1 }, bad: { count: 0, of: 1 }, pairs: { count: 0, of: 1 } },
      sample: { size: 4, of: 2, count: 1 },
    });
    const itself = await evaluationWith(pool, longs(1, 1), { judge: FAST });
    expect((await report(`?of=${itself.id}`)).report?.judge).toMatchObject({ itself: true });
  });
});

describe.skipIf(!hasTestDatabase)("two evaluations of the chats", () => {
  it("are compared on what both have held", async () => {
    const { pool, compare } = await setup();
    const base = await evaluationWith(
      pool,
      [...longs(2, 8), { test: "thanks" }, { test: "read-file", version: "older" }],
      hour(2),
    );
    const next = await evaluationWith(
      pool,
      [
        ...longs(8, 8, { seconds: 20, input_tokens: 190 }),
        { test: "thanks", ...missed },
        { test: "read-file" },
      ],
      { ...hour(1), model: SLOW },
    );
    // Whichever is looked at, the older one is the one to compare with.
    for (const { id } of [base, next]) {
      const { chosen, comparison } = await compare(`?of=${id}`);
      expect(chosen).toBe(id);
      expect(comparison).toMatchObject({
        base: { id: base.id },
        next: { id: next.id },
        differs: ["model"],
        unknown: null,
        shared: { short: 1, long: 8 },
        scores: { base: { right: { value: 25 } }, next: { right: { value: 100 } } },
        only: { base: [{ id: "thanks", long: false }], next: { length: 6 } },
        same: { right: 2, wrong: 0 },
      });
      const measures = comparison!.measures.map(({ measure, tied, base, next }) => [
        measure,
        tied,
        base,
        next,
      ]);
      expect(measures).toEqual([
        ["right", false, 25, 100],
        ["met", false, 25, 100],
        ["seconds", false, 10, 5],
        ["tokens", false, 100, 200],
      ]);
    }
  });

  it("are too close to tell when chance could have made the difference", async () => {
    const { pool, compare } = await setup();
    await evaluationWith(pool, longs(4, 6), hour(2));
    await evaluationWith(pool, longs(5, 6), hour(1));
    const { comparison } = await compare();
    expect(comparison).toMatchObject({ differs: [], unknown: null });
    expect(comparison!.measures[0]).toMatchObject({ measure: "right", tied: true });
  });

  it.each([
    [{ judge: FAST }, longs(4, 6), "graded", ["judge"]],
    [{ person: FAST }, longs(4, 6), "graded", ["person"]],
    [{}, longs(4, 6, { roles: "older" }), "graded", ["roles"]],
    [{ revision: "abc1234+changes" }, longs(4, 4), "few", ["app"]],
    [{}, [...longs(4, 6), long(0, [], { status: "queued", result: null })], "running", []],
    [
      {},
      [...longs(4, 6), long(0, [], { repeat: 2, status: "failed", reason: "provider" })],
      "gaps",
      [],
    ],
  ])("say nothing with %o", async (more, trials, unknown, differs) => {
    const { pool, compare } = await setup();
    const base = await evaluationWith(pool, longs(4, 6), hour(2));
    const next = await evaluationWith(pool, trials, { ...hour(1), ...more });
    const { comparison } = await compare(`?of=${next.id}&with=${base.id}`);
    expect(comparison).toMatchObject({ unknown, differs });
  });

  it("are chosen by what they share, of those that were graded alike", async () => {
    const { pool, compare } = await setup();
    const alike = await evaluationWith(pool, longs(4, 6), hour(4));
    await evaluationWith(pool, longs(4, 8), { ...hour(3), judge: FAST });
    await evaluationWith(pool, longs(1, 2), hour(2));
    const newest = await evaluationWith(pool, longs(4, 8), hour(1));
    const { chosen, comparison, evaluations } = await compare();
    expect(chosen).toBe(newest.id);
    expect(comparison?.base.id).toBe(alike.id);
    expect(evaluations.map(({ shared }) => shared)).toEqual([8, 2, 8, 6]);
    // By itself there is nothing to compare it with.
    const { pool: other, compare: alone } = await setup();
    expect(await alone()).toEqual({ evaluations: [], chosen: null, comparison: null });
    const { id } = await evaluationWith(other, longs(1, 6));
    expect(await alone()).toMatchObject({ chosen: id, comparison: null });
  });
});

describe.skipIf(!hasTestDatabase)("the grades of a judge", () => {
  it("wait for a person where it could not tell, and count as they say", async () => {
    const { pool, admin, grading, grades, rule } = await setup();
    const { id, trials } = await evaluationWith(pool, [
      long(0, ["met", "unclear", "missed"]),
      long(1, ["unclear"]),
    ]);
    expect(await grading()).toMatchObject({ inUse: SLOW, open: 2, judges: [] });
    const { total, rows } = await grades();
    expect(total).toBe(2);
    const mine = rows.find(({ trial }) => trial === trials[0])!;
    expect(mine).toMatchObject({ test: LONG[0], model: FAST, judge: SLOW, verdict: "unclear" });

    expect(await rule(mine.id, "missed", " It did not ask. ")).toMatchObject({ status: 200 });
    expect(await grades(`?evaluation=${id}`)).toMatchObject({ total: 1 });
    expect(await grades("?filter=ruled")).toMatchObject({
      total: 1,
      rows: [{ id: mine.id, ruling: "missed", ruledBecause: "It did not ask.", ruledBy: "Ada" }],
    });
    const trial = () => admin.get<ChatTrialDetail>(`/chat-evaluations/trials/${trials[0]}`);
    expect((await trial()).siblings).toMatchObject([{ right: false, unclear: 0 }]);
    // It was the judge who did not know, so that it says nothing about how often it is right.
    expect((await grading()).people).toEqual({
      met: { count: 0, of: 0 },
      missed: { count: 0, of: 0 },
    });
    // Taken back, it waits again.
    expect(await rule(mine.id, null)).toMatchObject({ status: 200 });
    expect((await grades()).total).toBe(2);
  });

  it("are looked at in a sample, half of it such that do not hold", async () => {
    const { pool, grades, grading, rule } = await setup();
    const many = Array.from({ length: 40 }, () => "met");
    await evaluationWith(pool, [long(0, [...many, ...Array.from({ length: 12 }, () => "missed")])]);
    const { rows, total } = await grades("?filter=sample");
    expect(total).toBe(20);
    expect(rows.filter(({ verdict }) => verdict === "missed")).toHaveLength(10);
    // They stay the same.
    const again = await grades("?filter=sample");
    expect(again.rows.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));
    for (const { id, verdict } of rows) if (verdict === "missed") await rule(id, "met");
    await rule(rows.find(({ verdict }) => verdict === "met")!.id, "met");
    expect((await grading()).people).toEqual({
      met: { count: 1, of: 1 },
      missed: { count: 0, of: 10 },
    });
  });

  it("of chats that people have graded say how good each judge is", async () => {
    const { pool, grading, rule, admin } = await setup();
    expect((await grading()).judges).toEqual([]);
    const right = await evaluationWith(pool, tried(["met", "missed"]), { ...JUDGES, ...hour(3) });
    await evaluationWith(pool, tried(["met", "unclear"]), { ...JUDGES, ...hour(2), judge: FAST });
    // The chats of that pair were others then.
    await evaluationWith(pool, tried(["met", "met"], { version: "older" }), {
      ...JUDGES,
      ...hour(1),
      judge: "test:third",
    });
    expect((await grading()).judges).toMatchObject([
      { model: SLOW, current: true, result: { pairs: { count: 1, of: 1 }, unclear: 0 } },
      { model: FAST, current: true, result: { pairs: { count: 0, of: 1 }, unclear: 1 } },
    ]);
    const detail = await admin.get<ChatTrialDetail>(`/chat-evaluations/trials/${right.trials[1]}`);
    expect(detail).toMatchObject({
      expected: "missed",
      right: true,
      test: { title: PAIR.title },
    });
    expect(await rule(detail.grades[0]!.id, "met")).toMatchObject({ status: 409 });
    expect(await rule(right.id, "met")).toMatchObject({ status: 404 });
  });

  it("are empty before there are any tables", async () => {
    const { grading, grades } = await setup({ tables: false });
    expect(await grading()).toMatchObject({ inUse: null, open: 0, judges: [] });
    expect(await grades()).toEqual({ total: 0, rows: [] });
  });
});

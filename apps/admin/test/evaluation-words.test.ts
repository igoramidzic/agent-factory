// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { limitOf, limitText } from "../src/web/components/limit-input";
import * as evaluations from "../src/web/lib/evaluations";
import { beside, fromZero, manifold, overTime, scores } from "../src/web/lib/scale";
import { evaluationWord, trialWord } from "../src/web/lib/words";
import {
  evaluationDetail,
  HAIKU,
  judgeResult,
  OPUS,
  past,
  result,
  setup,
  size,
  SONNET,
} from "./evaluation-answers";

const { conclusionOf, standingOf, handledBy, estimate } = evaluations;
const tokens = (input: number) => ({ input, cached: 0, output: 0 });
const high = { ...OPUS, effort: "high" as const };

describe("the name of a model", () => {
  it("says no more than it takes to tell it from the others", () => {
    const names = (...models: (typeof OPUS)[]) => models.map(evaluations.namesOf(models));
    expect(names(OPUS, SONNET)).toEqual(["Claude Opus 5.6", "Claude Sonnet 5.6"]);
    expect(names(OPUS, high, SONNET)).toEqual([
      "Claude Opus 5.6 (low)",
      "Claude Opus 5.6 (high)",
      "Claude Sonnet 5.6",
    ]);
    // The same model can come from two providers.
    expect(names(OPUS, { ...OPUS, model: "vertex:claude-opus-5-6" })).toEqual([
      "Claude Opus 5.6 (anthropic)",
      "Claude Opus 5.6 (vertex)",
    ]);
  });

  it("makes the title of an evaluation that has none", () => {
    const title = (kind: "reviews" | "judges", ...models: (typeof OPUS)[]) =>
      evaluations.titleOf({ name: "", kind, models });
    expect(title("reviews", OPUS, SONNET, HAIKU)).toBe(
      "Claude Opus 5.6, Claude Sonnet 5.6 and Claude Haiku 5.5",
    );
    expect(title("judges", OPUS, SONNET, HAIKU, high)).toBe("Judges: 4 models");
    expect(evaluations.titleOf({ name: "Mine", kind: "judges", models: [OPUS] })).toBe("Mine");
    // An evaluation with judges has no results of reviewers.
    const judges = evaluationDetail({ results: [], judges: [judgeResult(OPUS.model)] });
    expect(evaluations.modelsOf(judges)).toEqual([{ model: OPUS.model, effort: null }]);
  });
});

describe("what came out of an evaluation", () => {
  const best = result(OPUS, { score: { value: 88.4, low: 80, high: 95 }, tokens: tokens(90_000) });

  it("is one sentence that goes no further than the numbers", () => {
    expect(conclusionOf([])).toBeNull();
    expect(conclusionOf([result(OPUS, { score: null, reviews: 0 })])).toBeNull();
    expect(conclusionOf([best])).toBe("Claude Opus 5.6 scores 88 of 100. It found 12 of 15 bugs.");
    expect(conclusionOf([best, result(SONNET)])).toMatch(/^These are too few pull requests/);
    expect(conclusionOf([best, result(SONNET, { behind: { by: 13.2, tied: false } })])).toBe(
      "Claude Opus 5.6 reviews best. It is 13 points ahead of Claude Sonnet 5.6.",
    );
  });

  it("does not call a model better that others beat on the pull requests they share", () => {
    // While an evaluation runs, one can have had the easier ones so far.
    const ahead = result(SONNET, { behind: { by: -4, tied: false } });
    expect(conclusionOf([best, ahead])).toBe(
      "Claude Opus 5.6 scores highest, but Claude Sonnet 5.6 does better on the pull requests that both have reviewed. The scores are not about the same ones, so they do not say which model is better.",
    );
    expect(standingOf({ inUse: SONNET, results: [best, ahead] })).toBe(
      "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 scores higher, but Claude Sonnet 5.6 does better on the pull requests that both have reviewed.",
    );
    expect(standingOf({ inUse: OPUS, results: [best, ahead] })).toBe(
      "Claude Opus 5.6 reviews real requests. It has the highest score, but Claude Sonnet 5.6 does better on the pull requests that both have reviewed.",
    );
    expect(conclusionOf([best, result(SONNET, { behind: { by: 0.3, tied: false } })])).toBe(
      "Claude Opus 5.6 reviews best. It is less than a point ahead of Claude Sonnet 5.6.",
    );
  });

  it("goes by false alarms where there was no bug to find", () => {
    const clean = (of: typeof OPUS, falseAlarms: number, more = {}) =>
      result(of, { score: null, bugs: { count: 0, of: 0 }, falseAlarms, ...more });
    const none = "None of the reviewed pull requests has a planted bug, so there is no score.";
    expect(conclusionOf([clean(OPUS, 0), clean(SONNET, 0), clean(HAIKU, 1)])).toBe(
      `${none} Claude Opus 5.6 and Claude Sonnet 5.6 raised no false alarms.`,
    );
    // One that came to no result raised none either.
    const empty = clean(OPUS, 0, { reviews: 2, unfinished: 2 });
    expect(conclusionOf([clean(HAIKU, 0.5), empty, clean(SONNET, 2)])).toBe(
      `${none} Claude Haiku 5.5 raised the fewest false alarms.`,
    );
  });

  it("names the one that uses the fewest tokens where the scores say nothing", () => {
    const close = (of: typeof OPUS, input: number) =>
      result(of, { behind: { by: 2, tied: true }, tokens: tokens(input) });
    expect(conclusionOf([best, close(SONNET, 30_000), close(HAIKU, 45_000)])).toBe(
      "Claude Opus 5.6 scores highest, but Claude Sonnet 5.6 and Claude Haiku 5.5 are too close to tell apart on these pull requests. Of these, Claude Sonnet 5.6 uses the fewest tokens: 67% less.",
    );
    // A few percent are not worth a word.
    expect(conclusionOf([best, close(SONNET, 85_000)])).toBe(
      "Claude Opus 5.6 scores highest, but Claude Sonnet 5.6 is too close to tell apart on these pull requests.",
    );
  });

  it("tells how the model in use stands", () => {
    const stands = (...results: (typeof best)[]) => standingOf({ inUse: SONNET, results });
    expect(standingOf({ inUse: null, results: [best] })).toMatch(/^Auto review has not said yet/);
    expect(stands(best)).toBe(
      "Claude Sonnet 5.6 reviews real requests. It was not tried yet, so nothing can be compared with it.",
    );
    expect(stands(best, result(SONNET, { partly: true, cases: 4 }))).toContain(
      "It was only tried on 4 pull requests",
    );
    expect(stands(best, result(SONNET))).toContain("There are too few pull requests");
    expect(stands(best, result(SONNET, { behind: { by: 2, tied: true } }))).toBe(
      "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 scores higher, but too little to tell them apart.",
    );
    expect(stands(best, result(SONNET, { behind: { by: 1.2, tied: false } }))).toBe(
      "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 is 1 point ahead of it.",
    );
    const mine = result(SONNET);
    expect(stands(mine, result(OPUS, { behind: { by: 9, tied: false } }))).toBe(
      "Claude Sonnet 5.6 reviews real requests. No other one that was tried comes close to it.",
    );
    expect(stands(mine, result(OPUS, { behind: { by: 1, tied: true } }))).toBe(
      "Claude Sonnet 5.6 reviews real requests. No other one that was tried has a higher score.",
    );
    expect(stands(mine, result(OPUS, { partly: true }))).toBe(
      "Claude Sonnet 5.6 reviews real requests. No other one with as many pull requests has a higher score.",
    );
  });

  it("tells how big a change a model can handle", () => {
    const sizes = [size(0, 170, 14), size(1, 1190, 13), size(8, 3980, 3)];
    expect(handledBy({ sizes, handles: { lines: 1190, all: false } })).toBe(
      "Up to about 1,200 lines",
    );
    expect(handledBy({ sizes, handles: { lines: 170, all: false } })).toBe(
      "It finds less in anything bigger than 170 lines.",
    );
    expect(handledBy({ sizes, handles: { lines: 3980, all: true } })).toBe(
      "At least 4,000 lines. Nothing bigger was tried.",
    );
    expect(handledBy({ sizes, handles: null })).toMatch(/^It finds too little in the smallest/);
    expect(handledBy({ sizes: sizes.slice(0, 1), handles: null })).toMatch(/only tried on the/);
    expect(handledBy({ sizes: sizes.slice(1), handles: null })).toMatch(/not tried on the small/);
    expect(evaluations.handledIn({ lines: 1190, all: false })).toBe("up to 1,200 lines");
  });

  it("joins only scores that can be compared", () => {
    const scores = [
      past(OPUS, 9, 70),
      past(OPUS, 7, 72),
      past(OPUS, 3, 80, { differs: ["reviewer"] }),
      past(OPUS, 1, 81),
    ];
    expect(evaluations.runsOf(scores).map((run) => run.length)).toEqual([2, 2]);
    expect(evaluations.differenceOf({ differs: ["cases", "reviewer", "judge"] })).toBe(
      "other pull requests, other instructions for the reviewer and another way of grading",
    );
  });
});

describe("a quick selection", () => {
  const some = (
    group: ReturnType<typeof setup>["cases"][number]["group"],
    count: number,
    bugs: (index: number) => number,
  ) =>
    Array.from({ length: count }, (_, index) => ({
      ...setup().cases[0]!,
      id: `${group}/${index}`,
      group,
      bugs: bugs(index),
    }));

  it("has some of each kind, from all over the list, and some without a bug", () => {
    const cases = [
      ...some("standard", 40, (index) => (index % 4 ? 2 : 0)),
      ...some("infrastructure", 12, (index) => (index % 4 ? 2 : 0)),
      // A size says how much a model can handle, and nothing about how well it reviews.
      ...some("large", 1, () => 8).map((test) => ({ ...test, size: 3 })),
    ];
    const quick = evaluations.quickOf(cases);
    expect(quick.map(({ group }) => group).join(" ")).toBe(
      `${"standard ".repeat(10)}${"infrastructure ".repeat(4)}`.trim(),
    );
    expect(quick.filter(({ bugs }) => !bugs)).toHaveLength(4);
    const places = quick.slice(0, 10).map(({ id }) => Number(id.split("/")[1]));
    expect(Math.min(...places)).toBeLessThan(6);
    expect(Math.max(...places)).toBeGreaterThan(33);
    // Whoever picks it again gets the same, so that two evaluations can be compared.
    expect(evaluations.quickOf(cases)).toEqual(quick);
  });

  it("takes all there are of a small group", () => {
    const cases = some("standard", 3, () => 1);
    expect(evaluations.quickOf(cases)).toEqual(cases);
    expect(evaluations.quickOf([])).toEqual([]);
  });
});

describe("what an evaluation will take", () => {
  const usual = [
    { ...SONNET, caseId: "a", tokens: 40_000, seconds: 30 },
    { ...SONNET, caseId: "b", tokens: 20_000, seconds: 20 },
    { ...OPUS, caseId: "a", tokens: 80_000, seconds: 60 },
    // A judge has no effort, and says nothing about a reviewer.
    { model: OPUS.model, effort: null, caseId: "c", tokens: 7000, seconds: 5 },
  ];
  const chosen = { models: [SONNET], cases: ["a", "b"], repeats: 1, atOnce: 1 };

  it("goes by what earlier reviews took", () => {
    expect(estimate(usual, chosen)).toEqual({ tokens: 60_000, milliseconds: 50_000, unknown: 0 });
    expect(estimate(usual, { ...chosen, repeats: 3, atOnce: 2 })).toEqual({
      tokens: 180_000,
      milliseconds: 75_000,
      unknown: 0,
    });
    // However many run at once, it takes as long as the longest.
    expect(estimate(usual, { ...chosen, atOnce: 8 }).milliseconds).toBe(30_000);
  });

  it("guesses from other models where this one was never tried", () => {
    // On the first it took 80 where the average is 60, so it takes a third more on the second.
    const { tokens, unknown } = estimate(usual, { ...chosen, models: [OPUS] });
    expect(Math.round(tokens)).toBe(80_000 + Math.round((20_000 * 4) / 3));
    expect(unknown).toBe(0);
    expect(estimate(usual, { ...chosen, models: [HAIKU], cases: ["b", "c"] })).toMatchObject({
      tokens: 20_000,
      unknown: 1,
    });
  });

  it("goes by judges for judges", () => {
    const judge = { ...chosen, models: [{ model: OPUS.model, effort: null }], cases: ["a", "c"] };
    expect(estimate(usual, judge)).toEqual({ tokens: 7000, milliseconds: 5000, unknown: 1 });
    expect(estimate([], judge)).toEqual({ tokens: 0, milliseconds: 0, unknown: 2 });
    expect(estimate(setup().usual, { ...chosen, models: [] })).toMatchObject({ unknown: 0 });
  });

  it("is how long the rest of it takes while it runs", () => {
    const left = (more: Parameters<typeof result>[1]) =>
      evaluations.leftOf(evaluationDetail({ results: [result(OPUS, more)] }), 4);
    const trials = { waiting: 6, running: 4, done: 3, failed: 0 };
    expect(left({ trials, seconds: 30 })).toBe(60_000);
    expect(left({ trials, seconds: 0 })).toBeNull();
  });
});

describe("a limit of tokens", () => {
  it("is written in millions", () => {
    expect(["", " 2.5 ", "0,25", "3"].map(limitOf)).toEqual([null, 2_500_000, 250_000, 3e6]);
    expect(["x", "0", "-1", "1e9"].map(limitOf)).toEqual(Array(4).fill(undefined));
    expect([limitText(null), limitText(2_500_000)]).toEqual(["", "2.5"]);
  });
});

describe("the state of an evaluation", () => {
  const trials = { waiting: 0, running: 0, done: 3, failed: 0 };
  const word = (more: object) =>
    evaluationWord({ state: "finished", stopped: null, trials, ...more });
  const label = (more: object) => word(more).label;

  it("has a word of its own, also while it stops", () => {
    expect(label({})).toBe("Finished");
    expect(label({ trials: { ...trials, failed: 1 } })).toBe("Not all done");
    expect(label({ state: "running" })).toBe("Running");
    expect(label({ state: "running", stopped: "person" })).toBe("Stopping");
    const why = (["person", "tokens", "limit", "key", "closed", null] as const).map(
      (stopped) => word({ state: "stopped", stopped }).text,
    );
    expect(new Set(why).size).toBe(5);
    // Without a reason it was a person.
    expect(why.at(-1)).toBe(why[0]);
  });

  it("tells a model without a result from one that never had its turn", () => {
    expect(trialWord({ status: "done", reason: "time" }).label).toBe("No result");
    expect(trialWord({ status: "failed", reason: "provider" }).label).toBe("Failed");
    expect(trialWord({ status: "done", reason: null }).label).toBe("Done");
  });
});

describe("an axis", () => {
  const at = (axis: { ticks: { at: number }[] }) => axis.ticks.map(({ at }) => at);

  it("from zero has a little room above the highest", () => {
    const axis = fromZero(90_000);
    expect(axis.ticks.map(({ label }) => label)).toEqual(["0", "20K", "40K", "60K", "80K"]);
    expect(axis.place(90_000)).toBeLessThan(1);
    expect(axis.place(0)).toBe(0);
    expect(fromZero(0).place(0)).toBe(0);
  });

  it("of scores begins higher where all are high", () => {
    expect([scores(12), scores(45), scores(99)].map(at)).toEqual([
      [0, 50, 100],
      [40, 70, 100],
      [80, 90, 100],
    ]);
    expect(scores(45).place(70)).toBeCloseTo(0.5);
  });

  it("of sizes gives each step as many times more the same room", () => {
    const axis = manifold([170, 1200, 4000]);
    expect(axis.ticks.map(({ label }) => label)).toEqual(["300", "1,000", "3,000"]);
    expect(axis.place(400) - axis.place(200)).toBeCloseTo(axis.place(4000) - axis.place(2000));
    expect(axis.place(170)).toBeGreaterThan(0);
    expect(axis.place(4000)).toBeLessThan(1);
  });

  it("of time names the first day and the last", () => {
    const days = [Date.UTC(2026, 0, 3, 9), Date.UTC(2026, 0, 9, 9), Date.UTC(2026, 0, 31, 9)];
    const axis = overTime(days);
    expect(axis.ticks.map(({ label }) => label)).toEqual(["3 Jan", "31 Jan"]);
    expect(axis.place(days[1]!)).toBeCloseTo(0.04 + (0.92 * 6) / 28);
    // Two on one day need one name, and a single one stands in the middle.
    expect(overTime([days[0]!, days[0]! + 1000]).ticks).toHaveLength(1);
    expect(overTime([days[0]!]).place(days[0]!)).toBe(0.5);
  });

  it("of time goes by the days of the viewer", () => {
    vi.stubEnv("TZ", "America/New_York");
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(overTime([Date.UTC(2026, 11, 28, 2)]).ticks.map(({ label }) => label)).toEqual([
      "27 Dec",
    ]);
  });
});

describe("the names beside the dots", () => {
  const dot = (x: number, y: number, more = {}) => ({ x, y, high: y, low: y, width: 90, ...more });

  it("stand after a dot, or before it where there is no room", () => {
    expect(beside([dot(50, 50), dot(560, 100)], 600, 200)).toEqual([
      { before: false, y: 50 },
      { before: true, y: 100 },
    ]);
  });

  it("move out of each other's way", () => {
    const dots = [dot(300, 100), dot(304, 102), dot(296, 98)];
    const places = beside(dots, 600, 200);
    expect(places.every((place) => place)).toBe(true);
    const boxes = places.map((place, index) => {
      const from = place!.before ? dots[index]!.x - 100 : dots[index]!.x + 10;
      return { from, to: from + 90, y: place!.y };
    });
    for (const [index, one] of boxes.entries())
      for (const other of boxes.slice(index + 1))
        expect(
          Math.abs(one.y - other.y) >= 12 || one.to <= other.from || other.to <= one.from,
        ).toBe(true);
  });

  it("stay away where they would still cover each other", () => {
    const crowd = Array.from({ length: 12 }, () => dot(60, 50, { width: 110 }));
    const shown = beside(crowd, 200, 100).filter((place) => place).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(12);
  });
});

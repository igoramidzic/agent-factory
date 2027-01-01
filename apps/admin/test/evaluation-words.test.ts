// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { formatDollars } from "../src/web/lib/format";
import { costOf } from "../src/web/lib/prices";
import { estimate, quickOf } from "../src/web/lib/review-evaluations/estimate";
import { namesOf, sizeOf, titleOf } from "../src/web/lib/review-evaluations/names";
import {
  differenceOf,
  handledBy,
  handledIn,
  mistakeOf,
  runsOf,
  standingOf,
} from "../src/web/lib/review-evaluations/results";
import { evaluationWord, trialWord } from "../src/web/lib/review-evaluations/words";
import {
  beside,
  fromZero,
  inOrder,
  manifold,
  overTime,
  scores,
  zoomed,
} from "../src/web/lib/scale";
import { limitOf, limitText } from "../src/web/pages/review-evaluations/limit-input";
import { HAIKU, OPUS, past, result, setup, size, SONNET, took } from "./evaluation-answers";

const high = { ...OPUS, effort: "high" as const };

describe("the name of a model", () => {
  it("says no more than it takes to tell it from the others", () => {
    const names = (...models: (typeof OPUS)[]) => models.map(namesOf(models));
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
    const title = (more = {}) => titleOf({ name: "", ...high, ...more });
    // Nothing stands beside it to tell the effort from, so that is always there.
    expect(title()).toBe("Claude Opus 5.6 (high)");
    expect(title({ effort: null })).toBe("Claude Opus 5.6");
    expect(title({ name: "Mine" })).toBe("Mine");
  });

  it("is in what an evaluation takes in, unless that is its title", () => {
    const size = (name: string, repeats: number) => sizeOf({ ...OPUS, name, cases: 12, repeats });
    expect(size("Mine", 1)).toBe("Claude Opus 5.6 (low), 12 pull requests");
    expect(size("", 3)).toBe("12 pull requests, 3 tries each");
  });
});

describe("what came out of evaluations", () => {
  const best = result(OPUS, { score: { value: 88.4, low: 80, high: 95 } });

  it("does not call a model better that others beat on the pull requests they share", () => {
    // While an evaluation runs, one can have had the easier ones so far.
    const ahead = result(SONNET, { behind: { by: -4, tied: false } });
    expect(standingOf({ inUse: SONNET, results: [best, ahead] })).toBe(
      "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 scores higher, but Claude Sonnet 5.6 does better on the pull requests that both have reviewed.",
    );
    expect(standingOf({ inUse: OPUS, results: [best, ahead] })).toBe(
      "Claude Opus 5.6 reviews real requests. It has the highest score, but Claude Sonnet 5.6 does better on the pull requests that both have reviewed.",
    );
    const barely = result(SONNET, { behind: { by: 0.3, tied: false } });
    expect(standingOf({ inUse: SONNET, results: [best, barely] })).toBe(
      "Claude Sonnet 5.6 reviews real requests. Claude Opus 5.6 is less than a point ahead of it.",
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
    expect(handledIn({ lines: 1190, all: false })).toBe("up to 1,200 lines");
  });

  it("joins only scores that can be compared", () => {
    const scores = [
      past(OPUS, 9, 70),
      past(OPUS, 7, 72),
      past(OPUS, 3, 80, { differs: ["reviewer"] }),
      past(OPUS, 1, 81),
    ];
    expect(runsOf(scores).map((run) => run.length)).toEqual([2, 2]);
    expect(differenceOf({ differs: ["cases", "reviewer", "judge"] })).toBe(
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
    const quick = quickOf(cases);
    expect(quick.map(({ group }) => group).join(" ")).toBe(
      `${"standard ".repeat(10)}${"infrastructure ".repeat(4)}`.trim(),
    );
    expect(quick.filter(({ bugs }) => !bugs)).toHaveLength(4);
    const places = quick.slice(0, 10).map(({ id }) => Number(id.split("/")[1]));
    expect(Math.min(...places)).toBeLessThan(6);
    expect(Math.max(...places)).toBeGreaterThan(33);
    // Whoever picks it again gets the same, so that two evaluations can be compared.
    expect(quickOf(cases)).toEqual(quick);
  });

  it("takes all there are of a small group", () => {
    const cases = some("standard", 3, () => 1);
    expect(quickOf(cases)).toEqual(cases);
    expect(quickOf([])).toEqual([]);
  });
});

describe("a mistake of a judge", () => {
  it.each([
    ["twice", "false", "missed"],
    ["twice", "found", "mixed"],
    ["twice", "real", "mixed"],
    [null, "found", "believed"],
    [null, "real", "believed"],
    ["twice", "unclear", "unsure"],
    [null, "unclear", "unsure"],
  ] as const)("about %s that it called %s is %s", (bug, verdict, kind) => {
    expect(mistakeOf({ bug, verdict })).toBe(kind);
  });
});

describe("what an evaluation will take", () => {
  const usual = [
    { ...SONNET, caseId: "a", ...took(40_000), seconds: 30 },
    { ...SONNET, caseId: "b", ...took(20_000), seconds: 20 },
    { ...OPUS, caseId: "a", ...took(80_000), seconds: 60 },
    // A judge has no effort, and says nothing about a reviewer.
    { model: OPUS.model, effort: null, caseId: "c", ...took(7000), seconds: 5 },
  ];
  const chosen = { contender: SONNET, cases: ["a", "b"], repeats: 1, atOnce: 1 };
  const NONE = { input: 0, cached: 0, output: 0 };

  it("goes by what earlier reviews took", () => {
    expect(estimate(usual, chosen)).toEqual({
      ...took(60_000),
      milliseconds: 50_000,
      unknown: 0,
    });
    expect(estimate(usual, { ...chosen, repeats: 3, atOnce: 2 })).toEqual({
      ...took(180_000),
      milliseconds: 75_000,
      unknown: 0,
    });
    // However many run at once, it takes as long as the longest.
    expect(estimate(usual, { ...chosen, atOnce: 8 }).milliseconds).toBe(30_000);
  });

  it("guesses from other models where this one was never tried", () => {
    // On the first it took 80 where the average is 60, so it takes a third more on the second.
    const { tokens, judgeTokens, unknown } = estimate(usual, { ...chosen, contender: OPUS });
    const all = 80_000 + (20_000 * 4) / 3;
    expect(tokens.input).toBeCloseTo(0.8 * all);
    expect(tokens.output).toBeCloseTo(0.1 * all);
    expect(judgeTokens.input).toBeCloseTo(0.1 * all);
    expect(unknown).toBe(0);
    expect(estimate(usual, { ...chosen, contender: HAIKU, cases: ["b", "c"] })).toMatchObject({
      ...took(20_000),
      unknown: 1,
    });
  });

  it("goes by judges for judges", () => {
    const judge = { ...chosen, contender: { model: OPUS.model, effort: null }, cases: ["a", "c"] };
    expect(estimate(usual, judge)).toEqual({ ...took(7000), milliseconds: 5000, unknown: 1 });
    expect(estimate([], judge)).toEqual({
      tokens: NONE,
      judgeTokens: NONE,
      milliseconds: 0,
      unknown: 2,
    });
  });
});

describe("what tokens cost", () => {
  const tokens = { input: 1_000_000, cached: 600_000, output: 100_000 };

  it("takes what came from the cache at its own price", () => {
    // 0.4 million at $4, 0.6 at $0.20 and 0.1 at $20.
    expect(costOf("anthropic:claude-opus-5-6", tokens)).toBeCloseTo(3.72);
    expect(costOf("google:gemini-4-hydrogen", tokens)).toBeCloseTo(1.395);
  });

  it("is the same whoever serves a model, and for each date of it", () => {
    const cost = costOf("claude-sonnet-4-5", tokens);
    expect(cost).toBeCloseTo(2.88);
    for (const name of [
      "vertex:claude-sonnet-4-5@20250929",
      "anthropic:claude-sonnet-4-5-20250929",
    ])
      expect(costOf(name, tokens)).toBe(cost);
  });

  it("is not known for a model without a price here", () => {
    expect(costOf("vertex:gemini-9-pro", tokens)).toBeNull();
    // Not that of the model whose name it begins with.
    expect(costOf("anthropic:claude-opus-5-6-large", tokens)).toBeNull();
  });

  it("reads as dollars", () => {
    expect([0, 0.004, 0.4, 1234.5].map(formatDollars)).toEqual([
      "$0.00",
      "<$0.01",
      "$0.40",
      "$1,234.50",
    ]);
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

  it("shows only the part of the scores that is needed, so that close ones stand apart", () => {
    const at = (...ranges: { low: number; high: number }[]) =>
      zoomed(ranges).ticks.map(({ at }) => at);
    expect(at({ low: 69, high: 97 }, { low: 88, high: 100 })).toEqual([60, 70, 80, 90, 100]);
    expect(at({ low: 42, high: 58 })).toEqual([40, 50, 60]);
    expect(at({ low: 5, high: 95 })).toEqual([0, 20, 40, 60, 80, 100]);
    // Never so close that a small difference looks like a big one.
    expect(at({ low: 99, high: 100 })).toEqual([80, 90, 100]);
    expect(at({ low: 0, high: 2 })).toEqual([0, 10, 20]);
    expect(zoomed([{ low: 69, high: 97 }]).place(80)).toBeCloseTo(0.5);
  });

  it("gives each evaluation a place of its own, also where several are of one day", () => {
    const [early, late] = [Date.UTC(2026, 11, 27, 12), Date.UTC(2027, 0, 1, 12)];
    const axis = inOrder([early, late, late + 1000, late + 2000]);
    const places = [0, 1, 2, 3].map(axis.place);
    expect(places[1]! - places[0]!).toBeCloseTo(places[3]! - places[2]!);
    expect(places[3]! - places[2]!).toBeGreaterThan(0.25);
    expect(axis.ticks).toEqual([
      { at: 0, label: "27 Dec" },
      { at: 1, label: "1 Jan" },
    ]);
    expect(inOrder([early]).place(0)).toBe(0.5);
    // Of many days, only as many are written as have room.
    const days = inOrder(Array.from({ length: 30 }, (_, day) => early + day * 86_400_000));
    expect(days.ticks.length).toBeLessThan(6);
    expect(days.ticks.at(-1)!.at).toBe(29);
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

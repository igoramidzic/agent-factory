import { describe, expect, it } from "vitest";
import {
  choiceOf,
  releaseOf,
  USUAL_TARGETS,
  type Check,
  type Targets,
} from "../src/evaluations/release";
import { resultsOf } from "../src/evaluations/results";
import type { Contender, Trial } from "../src/evaluations/trials";
import { bug, trial, type Short } from "./in-memory";

const ONE: Contender = { model: "anthropic:claude-one", effort: "low" };
const TWO: Contender = { model: "anthropic:claude-two", effort: "low" };

/** Reviews of so many pull requests, each in so many tries. */
function reviews(
  cases: number,
  each: (index: number, repeat: number) => Short = () => ({}),
  { tries = 1, ...all }: Short & { tries?: number } = {},
): Trial[] {
  return Array.from({ length: cases * tries }, (_, position) => {
    const [index, repeat] = [position % cases, Math.floor(position / cases) + 1];
    return trial({ caseId: `shop/${index}`, repeat, ...all, ...each(index, repeat) });
  });
}
const release = (
  next: Trial[],
  current: Trial[] | null,
  more: { targets?: Partial<Targets>; finished?: boolean; prefer?: Contender[] } = {},
) =>
  releaseOf({
    next,
    current,
    finished: more.finished ?? true,
    prefer: more.prefer ?? [ONE],
    targets: { ...USUAL_TARGETS, ...more.targets },
  });
const statesOf = (checks: Check[]) =>
  Object.fromEntries(checks.map(({ measure, state }) => [measure, state]));

describe("whether a version can be released", () => {
  it("is yes when it is as good as the one in use in all that counts", () => {
    const { verdict, unknown, contender, cases, checks, lost } = release(reviews(20), reviews(20));
    expect([verdict, unknown, contender, cases, lost]).toEqual(["ready", null, ONE, 20, []]);
    expect(checks).toMatchObject([
      { measure: "bugs", current: 100, next: 100, target: 100, state: "met" },
      { measure: "falseAlarms", current: 0, next: 0, target: 0, state: "met" },
      { measure: "failed", current: 0, next: 0, target: 2, state: "met" },
      { measure: "tokens", current: 1100, next: 1100, state: "met" },
    ]);
    expect(checks[3]!.target).toBeCloseTo(1210);
  });

  it("is no when it is clearly worse in one of them", () => {
    const found = (index: number) => ({ found: index % 2 ? ["a"] : [] });
    const worse = release(reviews(20, found), reviews(20));
    expect(worse).toMatchObject({ verdict: "not_ready" });
    expect(statesOf(worse.checks)).toEqual({
      bugs: "missed",
      falseAlarms: "met",
      failed: "met",
      tokens: "met",
    });
    expect(worse.checks[0]).toMatchObject({ current: 100, next: 25, target: 100 });
    const louder = release(
      reviews(20, () => ({ wrong: 2 })),
      reviews(20),
    );
    expect(louder).toMatchObject({ verdict: "not_ready" });
    expect(louder.checks[1]).toMatchObject({ current: 0, next: 20, state: "missed" });
    const more = release(
      reviews(20, () => ({ tokens: { input: 1500, cached: 0, output: 100 } })),
      reviews(20),
    );
    expect(more.checks[3]).toMatchObject({ next: 1600, state: "missed" });
  });

  it("is open when it is worse by so little that it can be chance", () => {
    const low = { bugs: [bug("a", { severity: "low" }), bug("b")] };
    const { verdict, checks, lost } = release(
      reviews(20, (index) => (index ? {} : { found: ["b"] }), low),
      reviews(20, () => ({}), low),
    );
    expect([verdict, lost]).toEqual(["close", []]);
    expect(checks[0]).toMatchObject({ next: 97.5, state: "close" });
    expect(checks[0]!.chance).toBeGreaterThan(2.5);
  });

  it("goes by targets that people can change", () => {
    const [next, current] = [
      reviews(20, () => ({
        found: ["a"],
        wrong: 1,
        tokens: { input: 2000, cached: 0, output: 0 },
      })),
      reviews(20),
    ];
    expect(statesOf(release(next, current).checks)).toMatchObject({
      bugs: "missed",
      falseAlarms: "missed",
      tokens: "missed",
    });
    const loose = release(next, current, { targets: { bugs: 50, falseAlarms: 10, tokens: null } });
    expect(statesOf(loose.checks)).toEqual({
      bugs: "met",
      falseAlarms: "met",
      failed: "met",
      tokens: null,
    });
    // A serious bug that is never found any more has no target.
    expect(loose).toMatchObject({ verdict: "close", lost: { length: 20 } });
  });

  it("does not take a few failed reviews for a rule", () => {
    const failing =
      (count: number) =>
      (index: number): Short =>
        index < count ? { reason: "time", bugs: [], judge: null } : { bugs: [] };
    const state = (count: number, failed = 2) =>
      release(
        reviews(40, failing(count)),
        reviews(40, () => ({ bugs: [] })),
        {
          targets: { failed },
        },
      ).checks[2]!.state;
    // Three of 40 are what a rate of 2% comes to in less than one of 20 evaluations.
    expect([0, 1, 2, 3].map((count) => state(count))).toEqual(["met", "close", "close", "missed"]);
    expect([state(0, 0), state(1, 0), state(40, 100)]).toEqual(["met", "missed", "met"]);
  });

  it("is no when it never finds a serious bug that the one in use always does", () => {
    const blind = (index: number) => (index ? {} : { found: ["b"] });
    const tries = 3;
    const { verdict, lost } = release(
      reviews(40, blind, { tries }),
      reviews(40, () => ({}), { tries }),
    );
    expect([verdict, lost]).toEqual([
      "not_ready",
      [{ caseId: "shop/0", bug: bug("a"), tries: 3, sure: true }],
    ]);
    // With fewer tries, that happens by chance.
    const once = release(reviews(40, blind), reviews(40));
    expect(once).toMatchObject({ verdict: "close", lost: [{ sure: false }] });
    // Nor does it count when the one in use overlooks it as well now and then.
    const sometimes = reviews(
      40,
      (index, repeat) => (index || repeat > 1 ? {} : { found: ["b"] }),
      {
        tries,
      },
    );
    expect(release(reviews(40, blind, { tries }), sometimes).lost).toEqual([]);
  });

  it("only goes by the pull requests that both have reviewed", () => {
    const next = [
      ...reviews(10),
      ...reviews(30, (index) => ({ caseId: `other/${index}`, found: [] })),
    ];
    // It is another one by now.
    next[9] = { ...next[9]!, found: [], tested: { ...next[9]!.tested!, version: "v2" } };
    const { cases, checks } = release(next, reviews(10));
    expect(cases).toBe(9);
    expect(checks[0]).toMatchObject({ next: 100, state: "met" });
  });

  it("goes by the model that matters most of those that both tried", () => {
    const next = [...reviews(10, () => ({}), ONE), ...reviews(10, () => ({}), TWO)];
    const current = reviews(10, () => ({}), TWO);
    expect(release(next, current, { prefer: [ONE, TWO] }).contender).toEqual(TWO);
    expect(release(next, next, { prefer: [ONE, TWO] }).contender).toEqual(ONE);
  });

  it("cannot be told from everything", () => {
    const good = reviews(10);
    const unknown = (...input: Parameters<typeof release>) => {
      const { verdict, unknown, checks } = release(...input);
      // How it did on its own is there all the same.
      expect([verdict, checks[0]!.current, checks[0]!.next]).toEqual(["unknown", null, 100]);
      return unknown;
    };
    expect(unknown(good, good, { finished: false })).toBe("running");
    expect(unknown(good, null)).toBe("no_current");
    expect(
      unknown(
        good,
        reviews(10, () => ({}), TWO),
      ),
    ).toBe("no_model");
    const changed = reviews(10, (index) => ({ reviewer: index ? "r1" : "r2" }));
    expect(unknown(changed, good)).toBe("mixed");
    expect(
      unknown(
        good,
        reviews(10, (index) => ({ judge: index ? "j1" : "j2" })),
      ),
    ).toBe("mixed");
    expect(
      unknown(
        good,
        reviews(10, () => ({}), { judge: "j2" }),
      ),
    ).toBe("judge");
    expect(
      unknown(
        good,
        reviews(10, () => ({}), { judgeModel: "another" }),
      ),
    ).toBe("judge");
    expect(unknown(reviews(4), good)).toBe("few");
    const failed = Array.from({ length: 2 }, (_, index) => ({
      ...trial({ caseId: `shop/gone-${index}`, status: "failed", reason: "provider" }),
      tested: null,
    }));
    expect(unknown([...good, ...failed], good)).toBe("gaps");
    expect(release([...good, failed[0]!], good).verdict).toBe("ready");
  });
});

describe("which model to use", () => {
  const choice = (
    trials: Trial[],
    more: { inUse?: Contender | null; finished?: boolean; mixed?: boolean } = {},
  ) => choiceOf(resultsOf(trials), { inUse: ONE, finished: true, mixed: false, ...more });
  const many = { input: 5000, cached: 0, output: 0 };
  const poor = (index: number) => ({ found: index % 5 ? [] : ["a"] });

  it("is the one that reviews clearly best, whatever it uses", () => {
    const trials = [...reviews(20, poor, ONE), ...reviews(20, () => ({ tokens: many }), TWO)];
    expect(choice(trials)).toEqual({
      verdict: "switch",
      why: "best",
      model: TWO,
      inUse: ONE,
      level: [TWO],
    });
    expect(choice(trials, { inUse: TWO })).toMatchObject({ verdict: "keep", model: TWO });
    const other = { ...ONE, effort: "high" as const };
    expect(choice(trials, { inUse: other })).toMatchObject({ verdict: "use", model: TWO });
    expect(choice(trials, { inUse: null })).toMatchObject({ verdict: "use", inUse: null });
  });

  it("is the one with the fewest tokens of those that cannot be told apart", () => {
    const nearly = (index: number) => ({ tokens: many, ...(index ? {} : { found: ["b"] }) });
    const trials = [...reviews(20, nearly, ONE), ...reviews(20, () => ({}), TWO)];
    expect(choice(trials)).toMatchObject({ verdict: "switch", why: "frugal", model: TWO });
    expect(choice(trials).level).toHaveLength(2);
    // It is not worth a change for hardly anything.
    const alike = [
      ...reviews(20, () => ({ tokens: { input: 1190, cached: 0, output: 0 } }), ONE),
      ...reviews(20, () => ({}), TWO),
    ];
    expect(choice(alike)).toMatchObject({ verdict: "keep", why: "frugal", model: ONE });
  });

  it("is open as long as the reviews do not say it", () => {
    const both = [...reviews(20, () => ({}), ONE), ...reviews(20, () => ({}), TWO)];
    const why = (...input: Parameters<typeof choice>) => {
      const { verdict, why, model } = choice(...input);
      expect([verdict, model]).toEqual(["unknown", null]);
      return why;
    };
    expect(why(both, { finished: false })).toBe("running");
    expect(why(both, { mixed: true })).toBe("mixed");
    expect(why(reviews(20))).toBe("alone");
    // Two were tried, but one of them came to nothing.
    const failed = trial({ ...TWO, status: "failed" });
    expect(why([...reviews(20), failed])).toBe("unscored");
    expect(why([...reviews(3, () => ({}), ONE), ...reviews(3, () => ({}), TWO)])).toBe("few");
  });
});

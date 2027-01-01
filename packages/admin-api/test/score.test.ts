import { describe, expect, it } from "vitest";
import { student } from "../src/evaluations/statistics";
import { leadOf, scoreOf, type Outcome } from "../src/review-evaluations/score";

/** What a review of a case with two bugs came to, unless told otherwise. */
const outcome = (caseId: string, found: number, falseAlarms = 0, planted = 2): Outcome => ({
  caseId,
  planted,
  found,
  falseAlarms,
});
const cases = (count: number, of: (index: number) => Outcome) =>
  Array.from({ length: count }, (_, index) => of(index));
const rounded = (outcomes: Outcome[]) => {
  const { value, low, high } = scoreOf(outcomes)!;
  return [value, low, high].map(Math.round);
};

describe("the score of a model", () => {
  it("is 100 when it finds all and nothing else, and 0 when it says nothing", () => {
    const perfect = cases(20, (index) => outcome(`c${index}`, 2));
    const silent = cases(20, (index) => outcome(`c${index}`, 0));
    // It has not been wrong yet, which does not mean that it never will be.
    expect(rounded(perfect)).toEqual([100, 93, 100]);
    expect(rounded(silent)).toEqual([0, 0, 7]);
  });

  it("goes down alike for a bug that it misses and for one that is none", () => {
    // Three of four bugs, and three of four findings.
    expect(scoreOf([outcome("a", 2), outcome("b", 1, 1)])!.value).toBeCloseTo(75);
    const missed = scoreOf([outcome("a", 2), outcome("b", 1)])!.value;
    const alarmed = scoreOf([outcome("a", 2), outcome("b", 1, 1, 1)])!.value;
    expect(missed).toBeCloseTo(alarmed);
    expect(missed).toBeCloseTo((100 * 6) / 7);
  });

  it("goes down for findings in a change without a bug", () => {
    const quiet = scoreOf([outcome("a", 2), outcome("clean", 0, 0, 0)])!.value;
    const noisy = scoreOf([outcome("a", 2), outcome("clean", 0, 2, 0)])!.value;
    expect([quiet, noisy].map(Math.round)).toEqual([100, 67]);
  });

  it("counts each case once, however often it was tried", () => {
    const once = [outcome("a", 2), outcome("b", 0)];
    const often = [...once, outcome("a", 2), outcome("a", 2), outcome("a", 2)];
    expect(scoreOf(often)).toEqual(scoreOf(once));
    expect(scoreOf(often)!.value).toBeCloseTo((100 * 4) / 6);
  });

  it("is surer the more cases there are", () => {
    const width = (count: number) => {
      const { low, high } = scoreOf(cases(count, (index) => outcome(`c${index}`, index % 3)))!;
      return high - low;
    };
    expect(width(3)).toBeGreaterThan(width(12));
    expect(width(12)).toBeGreaterThan(2 * width(96));
  });

  it("says nothing about a model that had no bug to find", () => {
    expect(scoreOf([])).toBeNull();
    expect(scoreOf([outcome("clean", 0, 0, 0)])).toBeNull();
    // Or a false alarm would earn a score, and silence none.
    expect(scoreOf([outcome("clean", 0, 1, 0)])).toBeNull();
  });
});

describe("how far one model is ahead of another", () => {
  const good = cases(20, (index) => outcome(`c${index}`, index % 5 ? 2 : 1));

  it("is told only on cases that both have, and only with enough of them", () => {
    const others = cases(20, (index) => outcome(`other${index}`, 0));
    expect(leadOf(good, others)).toBeNull();
    expect(leadOf(good, [...others, ...good.slice(0, 4)])).toBeNull();
    expect(leadOf(good, [...others, ...good.slice(0, 5)])).toEqual({ by: 0, tied: true });
  });

  it("is no lead while chance could have done it", () => {
    // One bug less, in one of twenty cases.
    const close = good.map((one, index) => (index === 1 ? { ...one, found: 1 } : one));
    const { by, tied } = leadOf(good, close)!;
    expect([by > 0, tied]).toEqual([true, true]);
  });

  it("is one when the other misses more in case after case", () => {
    const worse = good.map((one) => ({ ...one, found: one.found - 1 }));
    expect(leadOf(good, worse)).toMatchObject({ tied: false });
    expect(leadOf(worse, good)!.by).toBeCloseTo(-leadOf(good, worse)!.by);
  });

  it("is told apart although some cases are much harder than others", () => {
    // On its own, each has a range as wide as the other's lead. Side by side they differ each time.
    const hard = (step: number) =>
      cases(16, (index) => outcome(`c${index}`, index % 2 ? 6 - step : 1, 0, 6));
    const [one, other] = [hard(0), hard(1)].map((outcomes) => scoreOf(outcomes)!);
    expect(other!.high).toBeGreaterThan(one!.low);
    expect(leadOf(hard(0), hard(1))).toMatchObject({ tied: false });
  });

  it("cannot be told where neither had anything to find", () => {
    const clean = cases(6, (index) => outcome(`c${index}`, 0, 0, 0));
    expect(leadOf(clean, clean)).toBeNull();
  });
});

it.each([
  [1, 12.706],
  [2, 4.303],
  [3, 3.182],
  [5, 2.571],
  [10, 2.228],
  [30, 2.042],
  [1000, 1.962],
])("knows how far %i degrees of freedom go", (free, value) =>
  expect(student(free)).toBeCloseTo(value, 1),
);

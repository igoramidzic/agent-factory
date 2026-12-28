import { describe, expect, it } from "vitest";
import { changeOf, glyphOf, inSteps, likely, mostGiven, spokenOf } from "../src/web/lib/feedback";
import { tally } from "./answers";

const rounded = (part: Parameters<typeof likely>[0]) => {
  const range = likely(part);
  return range && [range.low, range.value, range.high].map(Math.round);
};

describe("a share", () => {
  it("has the range in which it could lie, which is wide for a few findings", () => {
    expect(rounded({ count: 5, of: 10 })).toEqual([24, 50, 76]);
    expect(rounded({ count: 500, of: 1000 })).toEqual([47, 50, 53]);
    // None of three is not yet never.
    expect(rounded({ count: 0, of: 3 })).toEqual([0, 0, 56]);
    expect(rounded({ count: 3, of: 3 })).toEqual([44, 100, 100]);
    expect(rounded({ count: 0, of: 0 })).toBeNull();
  });

  it("only changed where that is more than chance", () => {
    expect(changeOf({ count: 60, of: 100 }, { count: 40, of: 100 })).toEqual({
      points: 20,
      clear: true,
    });
    expect(changeOf({ count: 40, of: 100 }, { count: 60, of: 100 })).toEqual({
      points: -20,
      clear: true,
    });
    expect(changeOf({ count: 6, of: 10 }, { count: 4, of: 10 })).toEqual({
      points: 20,
      clear: false,
    });
    expect(changeOf({ count: 6, of: 10 }, { count: 0, of: 0 })).toBeNull();
  });
});

describe("the days or weeks of a trend", () => {
  const periods = (count: number, findings: number) =>
    Array.from({ length: count }, (_, index) => ({ start: `w${index + 1}`, ...tally(findings) }));
  const steps = (count: number, findings: number, unit: "day" | "week" = "week") => {
    const { size, steps } = inSteps(periods(count, findings), unit);
    return [size, ...steps.map((step) => `${step.from}-${step.to}: ${step.findings}`)];
  };

  it("are taken together where one has too few findings", () => {
    expect(steps(4, 15)).toEqual([1, "w1-w1: 15", "w2-w2: 15", "w3-w3: 15", "w4-w4: 15"]);
    expect(steps(6, 8)).toEqual([2, "w1-w2: 16", "w3-w4: 16", "w5-w6: 16"]);
    // The last one is whole, and what is left over is at the start.
    expect(steps(14, 4)).toEqual([4, "w1-w2: 8", "w3-w6: 16", "w7-w10: 16", "w11-w14: 16"]);
  });

  it("stay enough to see a trend, however few findings there are", () => {
    expect(steps(4, 1)[0]).toBe(1);
    expect(steps(6, 1)[0]).toBe(2);
    expect([7, 14, 28].map((days) => steps(days, 1, "day")[0])).toEqual([2, 4, 7]);
  });
});

describe("the emojis", () => {
  it("are shown as such where they are known, the most given first", () => {
    expect(["thumbsup", "100", "party_parrot"].map(glyphOf)).toEqual([
      "👍",
      "💯",
      ":party_parrot:",
    ]);
    expect(["thumbsdown", "raised_hands"].map(spokenOf)).toEqual(["thumbs down", "raised hands"]);
    expect(mostGiven({ eyes: 1, heart: 3, "100": 1 }).map(({ name }) => name)).toEqual([
      "heart",
      "100",
      "eyes",
    ]);
  });
});

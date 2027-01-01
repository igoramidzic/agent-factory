import { describe, expect, it } from "vitest";
import { compare, type Check } from "../src/review-evaluations/comparison";
import { USUAL_TARGETS, type Targets } from "../src/review-evaluations/targets";
import type { Contender, Trial } from "../src/review-evaluations/trials";
import { bug, trial, type Short } from "./in-memory";

const TWO: Contender = { model: "anthropic:claude-two", effort: "low" };
/** What another version of the instructions made. */
const NEW = { reviewer: "r2" };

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
const compared = (
  next: Trial[],
  base: Trial[],
  { targets, finished = true }: { targets?: Partial<Targets>; finished?: boolean } = {},
) => compare({ next, base, finished, targets: { ...USUAL_TARGETS, ...targets } });
/** The same model with new instructions, beside the old ones. */
const release = (
  each: (index: number, repeat: number) => Short,
  base = reviews(20),
  { tries, ...all }: Short & { tries?: number } = {},
  targets?: Partial<Targets>,
) =>
  compared(
    reviews(new Set(base.map(({ caseId }) => caseId)).size, each, {
      ...NEW,
      ...all,
      ...(tries && { tries }),
    }),
    base,
    { ...(targets && { targets }) },
  );
const statesOf = (checks: Check[]) =>
  Object.fromEntries(checks.map(({ measure, state }) => [measure, state]));

describe("whether new instructions can take the place of the old ones", () => {
  it("is yes when they are as good in all that counts", () => {
    const { about, unknown, cases, checks, release: answer } = release(() => ({}));
    expect([about, unknown, cases]).toEqual([
      "instructions",
      null,
      { shared: 20, base: 20, next: 20 },
    ]);
    expect(answer).toEqual({ verdict: "ready", lost: [] });
    expect(checks).toMatchObject([
      { measure: "bugs", base: 100, next: 100, target: 100, state: "met", tied: true },
      { measure: "falseAlarms", base: 0, next: 0, target: 0, state: "met" },
      { measure: "failed", base: 0, next: 0, target: 2, state: "met" },
      { measure: "tokens", base: 1100, next: 1100, state: "met" },
    ]);
    expect(checks[3]!.target).toBeCloseTo(1210);
  });

  it("is no when they are clearly worse in one of them", () => {
    const worse = release((index) => ({ found: index % 2 ? ["a"] : [] }));
    expect(worse.release).toMatchObject({ verdict: "not_ready" });
    expect(statesOf(worse.checks)).toEqual({
      bugs: "missed",
      falseAlarms: "met",
      failed: "met",
      tokens: "met",
    });
    expect(worse.checks[0]).toMatchObject({ base: 100, next: 25, target: 100, tied: false });
    const louder = release(() => ({ wrong: 2 }));
    expect(louder.release).toMatchObject({ verdict: "not_ready" });
    expect(louder.checks[1]).toMatchObject({ base: 0, next: 20, state: "missed" });
    const more = release(() => ({ tokens: { input: 1500, cached: 0, output: 100 } }));
    expect(more.checks[3]).toMatchObject({ next: 1600, state: "missed" });
  });

  it("is open when they are worse by so little that it can be chance", () => {
    const low = { bugs: [bug("a", { severity: "low" }), bug("b")] };
    const { checks, release: answer } = release(
      (index) => (index ? {} : { found: ["b"] }),
      reviews(20, () => ({}), low),
      low,
    );
    expect(answer).toEqual({ verdict: "close", lost: [] });
    expect(checks[0]).toMatchObject({ next: 97.5, state: "close", tied: true });
    expect(checks[0]!.chance).toBeGreaterThan(2.5);
  });

  it("goes by targets that people can change", () => {
    const worse = () => ({ found: ["a"], wrong: 1, tokens: { input: 2000, cached: 0, output: 0 } });
    expect(statesOf(release(worse).checks)).toMatchObject({
      bugs: "missed",
      falseAlarms: "missed",
      tokens: "missed",
    });
    const targets = { bugs: 50, falseAlarms: 10, tokens: null };
    const loose = release(worse, undefined, {}, targets);
    expect(statesOf(loose.checks)).toEqual({
      bugs: "met",
      falseAlarms: "met",
      failed: "met",
      tokens: null,
    });
    // A serious bug that is never found any more has no target.
    expect(loose.release).toMatchObject({ verdict: "close", lost: { length: 20 } });
  });

  it("does not take a few failed reviews for a rule", () => {
    const state = (count: number, failed = 2) =>
      release(
        (index) => (index < count ? { reason: "time", bugs: [], judge: null } : { bugs: [] }),
        reviews(40, () => ({ bugs: [] })),
        {},
        { failed },
      ).checks[2]!.state;
    // Three of 40 are what a rate of 2% comes to in less than one of 20 evaluations.
    expect([0, 1, 2, 3].map((count) => state(count))).toEqual(["met", "close", "close", "missed"]);
    expect([state(0, 0), state(1, 0), state(40, 100)]).toEqual(["met", "missed", "met"]);
  });

  it("is no when they never find a serious bug that the old ones always do", () => {
    const blind = (index: number) => (index ? {} : { found: ["b"] });
    const tries = 3;
    const always = reviews(40, () => ({}), { tries });
    expect(release(blind, always, { tries }).release).toEqual({
      verdict: "not_ready",
      lost: [{ caseId: "shop/0", bug: bug("a"), tries: 3, sure: true }],
    });
    // With fewer tries, that happens by chance.
    expect(release(blind, reviews(40)).release).toMatchObject({
      verdict: "close",
      lost: [{ sure: false }],
    });
    // Nor does it count when the old ones overlook it as well now and then.
    const sometimes = reviews(
      40,
      (index, repeat) => (index || repeat > 1 ? {} : { found: ["b"] }),
      { tries },
    );
    expect(release(blind, sometimes, { tries }).release!.lost).toEqual([]);
  });
});

describe("two evaluations", () => {
  it("say which model reviews better, without a target", () => {
    const poor = reviews(20, (index) => ({ found: index % 2 ? [] : ["a"] }), TWO);
    const { about, lead, release, checks } = compared(poor, reviews(20));
    expect([about, release]).toEqual(["model", null]);
    expect(lead).toMatchObject({ tied: false });
    expect(lead!.by).toBeCloseTo(40 - 100);
    expect(checks.every(({ target, state }) => target === null && state === null)).toBe(true);
    // The other way round it is as far ahead.
    expect(compared(reviews(20), poor).lead!.by).toBeCloseTo(60);
    expect(
      compared(
        reviews(20, () => ({}), TWO),
        reviews(20),
      ).lead,
    ).toEqual({ by: 0, tied: true });
  });

  it("say what is not the same in them", () => {
    const about = (more: Short) =>
      compared(
        reviews(9, () => ({}), more),
        reviews(9),
      ).about;
    expect(about({})).toBe("nothing");
    expect(about(TWO)).toBe("model");
    expect(about({ effort: "high" })).toBe("model");
    expect(about(NEW)).toBe("instructions");
    expect(about({ ...TWO, ...NEW })).toBe("both");
  });

  it("are compared on nothing but the pull requests that both have reviewed", () => {
    const next = [
      ...reviews(10, () => ({}), TWO),
      ...reviews(30, (index) => ({ ...TWO, caseId: `other/${index}`, found: [] })),
    ];
    // It is another one by now.
    next[9] = { ...next[9]!, found: [], tested: { ...next[9]!.tested!, version: "v2" } };
    const { cases, checks, lead, only } = compared(next, reviews(12));
    expect(cases).toEqual({ shared: 9, base: 12, next: 40 });
    expect(checks[0]).toMatchObject({ base: 100, next: 100 });
    expect([lead, only]).toEqual([
      { by: 0, tied: true },
      { base: [], next: [] },
    ]);
  });

  it("can have had other numbers of tries", () => {
    const thrice = reviews(9, (_, repeat) => (repeat > 2 ? { found: ["a"] } : {}), {
      ...TWO,
      tries: 3,
    });
    const { checks, only } = compared(thrice, reviews(9));
    expect(checks[0]!.next).toBeCloseTo((100 * 5) / 6);
    expect(only).toEqual({ base: [], next: [] });
  });

  it("name the bugs that only one of them found", () => {
    const bugs = ["a", "b", "c", "d"].map((id) => bug(id));
    const { found, only } = compared(
      reviews(5, () => ({ found: ["a", "b"] }), { ...TWO, bugs }),
      reviews(5, (index) => ({ found: index ? ["a"] : ["a", "c"] }), { bugs }),
    );
    expect(found).toEqual({ both: 5, neither: 9 });
    expect(only.next.map(({ bug }) => bug.id)).toEqual(["b", "b", "b", "b", "b"]);
    expect(only.base).toEqual([{ caseId: "shop/0", bug: bug("c"), tries: 1 }]);
  });

  it("cannot always be compared", () => {
    const good = reviews(10);
    const why = (...input: Parameters<typeof compared>) => {
      const { unknown, lead, release } = compared(...input);
      expect([lead, release]).toEqual([null, null]);
      return unknown;
    };
    const other = (more: Short, count = 10) => reviews(count, () => ({}), more);
    expect(why(good, good, { finished: false })).toBe("running");
    const changed = reviews(10, (index) => ({ reviewer: index ? "r1" : "r2" }));
    expect(why(changed, good)).toBe("mixed");
    const regraded = reviews(10, (index) => ({ judge: index ? "j1" : "j2" }));
    expect(why(good, regraded)).toBe("mixed");
    expect(why(good, other({ judge: "j2" }))).toBe("judge");
    expect(why(good, other({ judgeModel: "another" }))).toBe("judge");
    expect(why(other(TWO, 4), good)).toBe("few");
    const sizes = (more: Short) =>
      reviews(6, (index) => ({ caseId: `change-size/shop-${index}`, size: index }), more);
    expect(why(sizes(TWO), sizes({}))).toBe("sizes");
    // What it says all the same is no verdict.
    expect(compared(good, other({ judge: "j2" })).checks[0]).toMatchObject({
      base: 100,
      next: 100,
    });
    expect(compared(sizes(TWO), sizes({})).checks).toEqual([]);
  });

  it("need nearly all of the reviews that both should have", () => {
    const failed = (caseId: string) => ({
      ...trial({ caseId, status: "failed", reason: "provider" }),
      tested: null,
    });
    const gone = ["shop/gone-0", "shop/gone-1"].map(failed);
    const good = reviews(10);
    const whole = reviews(12, (index) => (index < 10 ? {} : { caseId: `shop/gone-${index - 10}` }));
    expect(compared([...good, ...gone], whole).unknown).toBe("gaps");
    expect(compared([...good, gone[0]!], whole).unknown).toBeNull();
    // Nobody misses those that the other one never had.
    expect(compared([...good, ...gone], good).unknown).toBeNull();
  });

  it("have no score without a bug to find", () => {
    const clean = { bugs: [] };
    const { unknown, lead, checks } = compared(
      reviews(9, () => ({ wrong: 1 }), { ...TWO, ...clean }),
      reviews(9, () => ({}), clean),
    );
    expect([unknown, lead]).toEqual([null, null]);
    expect(checks[1]).toMatchObject({ base: 0, next: 10, tied: false });
  });
});

import { describe, expect, it } from "vitest";
import { handles, resultsOf, type SizeResult } from "../src/evaluations/results";
import type { TestedBug, Trial } from "../src/evaluations/trials";

const NO_TOKENS = { input: 0, cached: 0, output: 0 };
const bug = (id: string, more: Partial<TestedBug> = {}): TestedBug => ({
  id,
  severity: "high",
  kind: "logic",
  reach: "change",
  title: id,
  ...more,
});

interface Short extends Partial<Omit<Trial, "tested" | "verdicts">> {
  bugs?: TestedBug[];
  size?: number | null;
  lines?: number;
  wrong?: number;
  real?: number;
  unclear?: number;
}
/** A trial of a change with the bugs "a" and "b", that found both. */
const trial = ({
  bugs = [bug("a"), bug("b")],
  size = null,
  lines = 100,
  wrong = 0,
  real = 0,
  unclear = 0,
  ...more
}: Short = {}): Trial => {
  const found = more.found ?? bugs.map(({ id }) => id);
  return {
    id: "t",
    evaluation: "e",
    caseId: "shop/one",
    repeat: 1,
    status: "done",
    reason: null,
    model: "anthropic:claude-one",
    effort: "low",
    tested: { version: "v1", lines: { added: lines - 10, removed: 10 }, size, bugs },
    reviewer: "r1",
    judge: "j1",
    judgeModel: "judge",
    finishedAt: new Date(),
    seconds: 10,
    tokens: { input: 1000, cached: 400, output: 100 },
    judgeTokens: NO_TOKENS,
    served: ["claude-one"],
    shown: 1,
    ...more,
    found,
    verdicts: { found: found.length, real, false: wrong, unclear },
  };
};
const one = (trials: Trial[]) => resultsOf(trials)[0]!;

describe("what the trials say about a model", () => {
  it("is what it found, by severity, kind and place", () => {
    const bugs = [
      bug("a"),
      bug("b", { severity: "medium", kind: "security", reach: "repository" }),
      bug("c", { severity: "medium", kind: "errors", reach: "file" }),
    ];
    const result = one([
      trial({ bugs, found: ["a", "b"], wrong: 1, real: 2 }),
      trial({ bugs, found: ["a"], caseId: "shop/two", unclear: 1 }),
    ]);
    expect(result).toMatchObject({
      model: "anthropic:claude-one",
      effort: "low",
      reviews: 2,
      cases: 2,
      bugs: { count: 3, of: 6 },
      severity: { high: { count: 2, of: 2 }, medium: { count: 1, of: 4 }, low: { of: 0 } },
      kind: { logic: { count: 2 }, security: { count: 1, of: 2 }, errors: { count: 0, of: 2 } },
      reach: { change: { count: 2 }, file: { count: 0 }, repository: { count: 1, of: 2 } },
      falseAlarms: 0.5,
      real: 2,
      unclear: 1,
      unfinished: 0,
      tokens: { input: 1000, cached: 400, output: 100 },
      seconds: 10,
    });
  });

  it("counts what it said about something else neither for nor against it", () => {
    const plain = one([trial()]);
    expect(one([trial({ real: 3, unclear: 2 })]).score).toEqual(plain.score);
    expect(one([trial({ wrong: 1 })]).score!.value).toBeLessThan(plain.score!.value);
  });

  it("counts a review without a result as one that found nothing", () => {
    const late = trial({ found: [], reason: "time", caseId: "shop/two", seconds: 1200 });
    const result = one([trial(), late]);
    expect(result).toMatchObject({ reviews: 2, unfinished: 1, bugs: { count: 2, of: 4 } });
    expect(result.score!.value).toBeCloseTo((100 * 4) / 6);
  });

  it("leaves out trials that something else kept from a result, and those to come", () => {
    const result = one([
      trial(),
      trial({ status: "failed", reason: "provider", tested: undefined, found: [] } as Short),
      trial({ status: "running", found: [] }),
      trial({ status: "waiting", found: [] }),
    ]);
    expect(result.trials).toEqual({ waiting: 1, running: 1, done: 1, failed: 1 });
    expect(result).toMatchObject({ reviews: 1, bugs: { count: 2, of: 2 } });
  });

  it("tells how often it leaves a change without a bug alone", () => {
    const clean = { bugs: [], found: [] };
    const result = one([
      trial(),
      trial({ ...clean, caseId: "shop/x" }),
      trial({ ...clean, caseId: "shop/y", wrong: 2 }),
      // Whoever says nothing for want of time does not leave it alone.
      trial({ ...clean, caseId: "shop/z", reason: "time" }),
    ]);
    expect(result.clean).toEqual({ count: 1, of: 2 });
  });

  it("tells whether it finds the same bugs each time, when it had several tries", () => {
    expect(one([trial()]).steady).toBeNull();
    const again = one([trial(), trial({ repeat: 2, found: ["a"] })]);
    expect(again.steady).toEqual({ count: 1, of: 2 });
  });

  it("names the models that answered in its place", () => {
    const result = one([
      trial({ served: ["claude-one-20261201"] }),
      trial({ served: ["claude-one", "claude-two"] }),
      trial({ served: ["claude-two"] }),
      trial({ served: [] }),
    ]);
    expect(result.replaced).toEqual([{ model: "claude-two", reviews: 2 }]);
  });

  it("takes the median of the time, which one slow review does not change", () => {
    const seconds = (...all: number[]) =>
      one(all.map((value) => trial({ seconds: value }))).seconds;
    expect([seconds(3, 1, 900), seconds(1, 3), seconds(7)]).toEqual([3, 2, 7]);
  });
});

describe("the order of the models", () => {
  const all = Array.from({ length: 8 }, (_, index) => `shop/${index}`);
  const tries = (
    model: string,
    found: (index: number) => string[],
    effort: Trial["effort"] = "low",
  ) => all.map((caseId, index) => trial({ model, effort, caseId, found: found(index) }));

  it("is by score, with what the best is ahead by", () => {
    const results = resultsOf([
      ...tries("weak", () => ["a"]),
      ...tries("strong", () => ["a", "b"]),
      ...tries("strong", (index) => (index ? ["a", "b"] : ["a"]), "high"),
      trial({ model: "new", status: "waiting", tested: null, found: [] } as unknown as Short),
    ]);
    expect(results.map(({ model, effort, behind }) => [model, effort, behind?.tied])).toEqual([
      ["strong", "low", undefined],
      // It missed one of sixteen, which can be chance.
      ["strong", "high", true],
      ["weak", "low", false],
      ["new", "low", undefined],
    ]);
    expect(results[2]!.behind!.by).toBeCloseTo(100 - 200 / 3);
    expect(results[3]).toMatchObject({ score: null, reviews: 0, steady: null, handles: null });
  });

  it("goes by false alarms where no change had a bug", () => {
    const clean = (model: string, more: Short[]) =>
      more.map((one, index) => trial({ bugs: [], model, caseId: all[index]!, ...one }));
    const results = resultsOf([
      ...clean("noisy", [{ wrong: 3 }, { wrong: 1 }]),
      ...clean("silent", [{ reason: "time" }, { reason: "time" }]),
      ...clean("careless", [{}, { wrong: 1 }]),
      ...clean("careful", [{}, {}]),
      trial({ model: "new", status: "waiting", tested: null, found: [] } as unknown as Short),
    ]);
    expect(results.map(({ model, score }) => [model, score])).toEqual(
      ["careful", "careless", "silent", "noisy", "new"].map((model) => [model, null]),
    );
  });

  it("has those last that had only a few of the cases, when they come from several evaluations", () => {
    const trials = [
      ...tries("weak", () => ["a"]),
      ...tries("strong", () => ["a", "b"]).slice(0, 6),
      ...tries("middle", (index) => (index % 2 ? ["a", "b"] : ["a"])),
      ...tries("nearly", () => ["a", "b"]).slice(0, 7),
    ];
    const order = (several: boolean) =>
      resultsOf(trials, { several }).map(({ model, partly }) => [model, partly]);
    expect(order(true)).toEqual([
      ["nearly", false],
      ["middle", false],
      ["weak", false],
      ["strong", true],
    ]);
    expect(order(false).map(([model]) => model)).toEqual(["strong", "nearly", "middle", "weak"]);
    // It is still compared, on what it did have.
    const strong = resultsOf(
      trials.filter(({ model }) => model !== "nearly"),
      { several: true },
    );
    expect(strong.at(-1)).toMatchObject({ model: "strong", behind: { tied: true } });
    expect(strong.at(-1)!.behind!.by).toBeLessThan(0);
  });
});

describe("the size that a model can handle", () => {
  const eight = Array.from({ length: 8 }, (_, index) => bug(`b${index}`));
  const step = (size: number, lines: number, count: number, more: Short = {}) =>
    trial({
      caseId: `change-size/shop-${size}`,
      bugs: eight,
      size,
      lines,
      found: eight.slice(0, count).map(({ id }) => id),
      ...more,
    });

  it("is told apart from the score, step by step", () => {
    const result = one([
      trial(),
      step(2, 3000, 3, { shown: 0.6, seconds: 40 }),
      step(0, 600, 6),
      step(1, 1500, 5),
      step(1, 1500, 6, { repeat: 2, wrong: 1 }),
    ]);
    expect(result).toMatchObject({ reviews: 1, bugs: { count: 2, of: 2 } });
    expect(result.sizes).toMatchObject([
      { step: 0, lines: 600, reviews: 1, bugs: { count: 6, of: 8 }, falseAlarms: 0, shown: 1 },
      { step: 1, lines: 1500, reviews: 2, bugs: { count: 11, of: 16 }, falseAlarms: 0.5 },
      { step: 2, lines: 3000, reviews: 1, bugs: { count: 3, of: 8 }, shown: 0.6, seconds: 40 },
    ]);
    expect(result.handles).toEqual({ lines: 1500, all: false });
  });

  it("knows from the others how much of a change a model was given that came to no result", () => {
    const late = { model: "late", reason: "time", shown: null } as const;
    const results = (more: Short) =>
      resultsOf([step(1, 9000, 0, late), step(1, 9000, 4, { shown: 0.6, ...more })]);
    const of = (some: ReturnType<typeof results>) =>
      some.find(({ model }) => model === "late")!.sizes[0]!.shown;
    expect(of(results({}))).toBe(0.6);
    // Not from another version of it, and then nobody knows.
    const { tested } = step(1, 9000, 0);
    const other = { ...step(1, 9000, 4, { shown: 0.6 }), tested: { ...tested!, version: "v2" } };
    expect(resultsOf([step(1, 9000, 0, late), other]).map(({ sizes }) => sizes[0]!.shown)).toEqual([
      0.6,
      null,
    ]);
  });

  it("goes by the services that the model had in every size", () => {
    const other = (size: number, count: number) =>
      step(size, 900, count, { caseId: `change-size/bank-${size}` });
    const both = [step(0, 600, 8), step(1, 1500, 8), other(0, 4), other(1, 2)];
    expect(one(both).sizes).toMatchObject([
      { lines: 750, bugs: { count: 12, of: 16 } },
      { lines: 1200, bugs: { count: 10, of: 16 } },
    ]);
    // The second one was left out of the biggest, whose bugs are not to be held against the others.
    expect(one([...both, step(2, 3000, 8)])).toMatchObject({
      sizes: [{ lines: 600 }, { lines: 1500 }, { lines: 3000 }],
      handles: { lines: 3000, all: true },
    });
    // Neither was tried in every size.
    expect(one([step(0, 600, 8), step(1, 1500, 8), other(2, 1)]).sizes).toHaveLength(2);
  });

  it("puts those in an order that have no score", () => {
    const of = (model: string, count: number) =>
      [0, 1].map((size) => step(size, 600 * (size + 1), count, { model }));
    const results = resultsOf([...of("weak", 3), ...of("strong", 8), ...of("middle", 5)]);
    expect(results.map(({ model, behind }) => [model, behind])).toEqual([
      ["strong", null],
      ["middle", null],
      ["weak", null],
    ]);
  });

  const sizes = (...counts: number[]) =>
    counts.map((count, index) => ({
      step: index,
      lines: 1000 * (index + 1),
      bugs: { count, of: 10 },
    })) as SizeResult[];

  it.each([
    ["nothing bigger was tried", [8, 8, 7], { lines: 3000, all: true }],
    ["it finds much less at once", [10, 7, 7], { lines: 1000, all: false }],
    ["a dip was chance, as the next size shows", [10, 7, 10], { lines: 3000, all: true }],
    ["a lucky step evens out with the one before", [10, 6, 8, 2], { lines: 1000, all: false }],
    ["it still finds four in five", [10, 8, 7], { lines: 2000, all: false }],
  ])("ends where %s", (_, counts, expected) => expect(handles(sizes(...counts))).toEqual(expected));

  it("is not known when the smallest change was not tried, or hardly any bug found there", () => {
    expect(handles([])).toBeNull();
    expect(handles(sizes(8))).toBeNull();
    expect(handles(sizes(8, 8).slice(1))).toBeNull();
    expect(handles(sizes(8, 8, 8).slice(1))).toBeNull();
    expect(handles(sizes(2, 2))).toBeNull();
    const [small, big] = sizes(4, 4);
    const often = { count: 4, of: 40 };
    expect(handles([small!, big!].map((size) => ({ ...size, bugs: often })))).toBeNull();
  });
});

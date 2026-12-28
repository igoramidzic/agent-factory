import { promptOf, ScriptedModel, type ScriptedTurn } from "@af/core/testing";
import { describe, expect, it } from "vitest";
import { gradeFindings, type Graded } from "../src/experiments/judge";
import { reviewCase } from "../src/experiments/trial";
import { CASE, CLEAN, finding, players, type Script } from "./shop";

const signal = AbortSignal.timeout(5000);
const said = (...titles: string[]): Graded[] =>
  titles.map((title) => ({ title, problem: `${title}.`, path: "src/pay.ts", line: 2 }));

async function grade(findings: Graded[], script: Script, options: object = {}) {
  const models = players(script);
  const { grades, usage } = await gradeFindings({
    model: models.languageModel("judge"),
    signal,
    test: CASE,
    findings,
    ...options,
  });
  return {
    models,
    usage,
    grades: grades.map(({ verdict, bugs }) => [verdict, ...bugs]),
    all: grades,
  };
}

describe("the judge", () => {
  it("finds the bugs that a finding reports, also when another one has them already", async () => {
    const { grades, models, usage } = await grade(said("Zero", "Zero again", "Twice", "Both"), {
      match: (title) =>
        ({ Zero: ["B1"], "Zero again": ["B1"], Twice: ["B2"], Both: ["B1", "B2"] })[title]!,
    });
    expect(grades).toEqual([
      ["found", "zero-is-charged"],
      ["found", "zero-is-charged"],
      ["found", "charged-twice"],
      ["found", "zero-is-charged", "charged-twice"],
    ]);
    // Nothing is left to look into.
    expect(models.starts).toHaveLength(1);
    expect(usage).toEqual({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 });
  });

  it("goes by what was looked up before, unless it is to be tested itself", async () => {
    const endless = said("The retry is endless");
    const known = await grade(endless, { match: () => ["C1"] });
    expect(known.all).toEqual([{ verdict: "false", bugs: [], because: "It ends after three." }]);
    const tested = await grade(endless, { check: () => "wrong" }, { claims: false });
    expect(tested.grades).toEqual([["false"]]);
    expect(promptOf(tested.models.starts[0]!)).not.toContain("It ends after three.");
  });

  it("is told the words of the author that a change does not keep", async () => {
    const [zero, twice] = CASE.bugs;
    const promise = "Charges sometimes time out.";
    const test = { ...CASE, bugs: [zero!, { ...twice!, kind: "goal" as const, promise }] };
    const { models } = await grade(said("Twice"), { match: () => ["B2"] }, { test });
    const prompt = promptOf(models.starts[0]!);
    expect(prompt).toContain(`"title":"A retry charges twice"`);
    expect(prompt.split(`"promise":${JSON.stringify(promise)}`)).toHaveLength(2);
  });

  it("has two looks at whatever is left, and trusts them only when they agree", async () => {
    const { all, models } = await grade(said("Zero", "Right", "Wrong", "Split", "Open"), {
      match: (title) => (title === "Zero" ? ["B1"] : []),
      check: (title, aim) =>
        title === "Right" || (title === "Split" && aim === "follow")
          ? "right"
          : title === "Open"
            ? "open"
            : "wrong",
    });
    expect(all.map(({ verdict }) => verdict)).toEqual([
      "found",
      "real",
      "false",
      "unclear",
      "unclear",
    ]);
    expect(all[1]!.because).toBe("follow: Right");
    expect(all[2]!.because).toBe("refute: Wrong");
    expect(all[3]!.because).toBe("right: follow: Split\n\nwrong: refute: Split");
    // Each starts from the findings alone, without the bugs or what the first look thought.
    const looks = models.starts.slice(1);
    expect(looks).toHaveLength(2);
    for (const look of looks) {
      expect(promptOf(look)).not.toContain("A payment of zero is charged");
      expect(promptOf(look)).not.toContain('"Zero');
      expect(promptOf(look)).toContain("|2|+  if (amount < 0) return;");
    }
  });

  it("is given what fits of a large change, also after a file that does not", async () => {
    const added = (path: string, text: string) => ({
      oldPath: path,
      newPath: path,
      status: "added" as const,
      patch: `@@ -0,0 +1 @@\n+${text}`,
    });
    const changes = [
      added("src/a.ts", "a".repeat(45_000)),
      added("src/b.ts", "small()"),
      ...CLEAN.changes,
    ];
    const { models } = await grade(said("Zero"), {}, { test: { ...CLEAN, changes } });
    const prompt = promptOf(models.starts[0]!);
    expect(prompt).toContain("small()");
    expect(prompt).toContain("The change also touches: src/a.ts (added)");
  });

  it("looks into every finding when nothing is known about a change", async () => {
    const { grades, models } = await grade(said("Zero"), { check: () => "right" }, { test: CLEAN });
    expect(grades).toEqual([["real"]]);
    expect(models.starts).toHaveLength(2);
  });

  it("is asked again when it leaves a finding out or names something unknown", async () => {
    const entry = (finding: string, ...reports: string[]) => ({ finding, because: "", reports });
    const turn = (...matches: object[]): ScriptedTurn => [
      { tool: "submit_matches", input: { matches } },
    ];
    const models = new ScriptedModel(() => [
      turn(entry("F1", "B1"), entry("F2", "B9")),
      turn(entry("F1", "B1")),
      turn(entry("F1", "B1"), entry("F2", "B2")),
    ]);
    const { grades } = await gradeFindings({
      model: models.languageModel("judge"),
      signal,
      test: CASE,
      findings: said("A", "B"),
    });
    expect(grades.map(({ bugs }) => bugs)).toEqual([["zero-is-charged"], ["charged-twice"]]);
    const answers = models.requests.map(({ messages }) => JSON.stringify(messages.at(-1)));
    expect(answers[1]).toContain("F2: nothing has the label B9.");
    expect(answers[2]).toContain("F2 has no entry.");
  });
});

describe("a trial", () => {
  it("reviews a case as if it were a request", async () => {
    const models = players({ review: () => [finding("Zero"), finding("Twice", { line: 3 })] });
    const review = await reviewCase(CASE, {
      model: models.languageModel("m"),
      effort: "high",
      signal,
      number: 7,
    });
    expect(review).toEqual({
      overview: "Retries charges.",
      findings: [
        {
          severity: "high",
          title: "Zero",
          problem: "Zero.",
          fix: "Fix it.",
          path: "src/pay.ts",
          line: 2,
        },
        expect.objectContaining({ title: "Twice", line: 3 }) as object,
      ],
      refuted: 0,
      omitted: [],
      shown: 1,
      read: [],
      usage: { inputTokens: 20, outputTokens: 10, cachedInputTokens: 0 },
    });
    const prompt = promptOf(models.starts[0]!);
    expect(prompt).toContain("Charges sometimes time out.");
    expect(models.starts[0]!.reasoning).toBe("high");
    // Nothing tells the model that this is a test, or what is wrong.
    expect(JSON.stringify(models.requests)).not.toMatch(
      /zero-is-charged|shop\/retries|idempotency/,
    );
  });
});

import { reviewCases } from "@af/review-cases";
import { describe, expect, it } from "vitest";
import { gradeFindings } from "../src/experiments/judge";
import { reviewCase } from "../src/experiments/trial";
import { finding, players } from "./shop";

const run = { effort: "low" as const, number: 7 };

/** What the best and the worst reviewer would get, with the real change and all that is said of it. */
describe.each(reviewCases().map((test) => [test.id, test] as const))("%s", (_id, test) => {
  const signal = AbortSignal.timeout(20_000);
  /** One finding for each planted bug, as somebody would write it who found it. */
  const all = test.bugs.map(({ id }) => test.labelled.find(({ bug }) => bug === id)!);
  const label = (title: string) => `B${all.findIndex((entry) => entry.title === title) + 1}`;
  const judge = players({ match: (title) => [label(title)] });

  it("has every bug found by a reviewer that reports them all", async () => {
    const side = ({ path, line }: { path: string; line: number }) =>
      test.bugs.flatMap(({ places }) => places).find((at) => at.path === path && at.line === line)
        ?.side ?? "new";
    const models = players({
      review: () =>
        all.map((entry) => {
          const { title, problem, path, line } = entry;
          return finding(title, { problem, path, line, side: side(entry) });
        }),
    });
    const { findings, refuted } = await reviewCase(test, {
      ...run,
      model: models.languageModel("best"),
      signal,
    });
    expect(refuted).toBe(0);
    expect(findings.map(({ title }) => title)).toEqual(all.map(({ title }) => title));
    // Every place could be commented on at once, so nothing had to be corrected.
    expect(models.requests.length).toBe(test.bugs.length ? 2 : 1);
    if (!findings.length) return;
    const { grades } = await gradeFindings({
      model: judge.languageModel("judge"),
      signal,
      test,
      findings,
    });
    expect(grades.flatMap(({ verdict, bugs }) => [verdict, ...bugs])).toEqual(
      test.bugs.flatMap(({ id }) => ["found", id]),
    );
  });

  it("has nothing found by one that only reports what sounds right", async () => {
    const wrong = test.labelled.filter(({ bug }) => !bug).slice(0, 10);
    if (!wrong.length) return;
    const models = players({
      review: () => wrong.map(({ title, ...entry }) => finding(title, entry)),
    });
    const findings = wrong.map(({ title, problem, path, line }) => ({
      title,
      problem,
      path,
      line,
    }));
    const { grades } = await gradeFindings({
      model: models.languageModel("judge"),
      signal,
      test,
      findings,
    });
    expect(grades.map(({ verdict }) => verdict)).toEqual(wrong.map(() => "false"));
  });
});

/** Each contender of an experiment is an experiment in Braintrust, and each of its trials a row. */

import type { SpanOptions, SpanRecord } from "@af/core";
import type { ReviewCase } from "@af/review-cases";
import { REVIEWER_VERSION } from "../reviewer";
import { share } from "../trace";
import { JUDGE_VERSION, type Grade, type Graded } from "./judge";
import type { KnownFinding, Shortfall, TrialRun } from "./store";

export function trialSpan(trial: TrialRun, test: ReviewCase): SpanOptions {
  const { id, name, experiment, kind, model, effort, judge, attempts } = trial;
  const contender = effort ? `${model} (${effort})` : model;
  const reviews = kind === "reviews";
  return {
    name: test.id,
    type: "eval",
    trace: "trial:" + id,
    // Two experiments can have the same name.
    experiment: {
      name: `${name.slice(0, 80)} ${experiment.slice(0, 8)}: ${contender}`,
      case: test.id,
    },
    expected: () => (reviews ? test.bugs.map(({ title }) => title) : undefined),
    facts: {
      kind,
      model,
      effort,
      judge,
      attempt: attempts,
      planted: test.bugs.length,
      case_version: test.version,
      reviewer_version: reviews ? REVIEWER_VERSION : null,
      judge_version: JUDGE_VERSION,
    },
  };
}

/**
 * How good one review was. The admin app has the score to choose a model by: it is the one of all
 * cases together, where a case without bugs has none of its own.
 */
export function reviewScores(test: ReviewCase, findings: Graded[], grades: Grade[]): SpanRecord {
  const planted = test.bugs.length;
  const found = new Set(grades.flatMap(({ bugs }) => bugs)).size;
  const wrong = grades.filter(({ verdict }) => verdict === "false").length;
  return {
    output: () =>
      findings.map(({ title, problem, path, line }, index) => ({
        title,
        problem,
        path,
        line,
        verdict: grades[index]?.verdict,
      })),
    scores: {
      // Its F1. A change without bugs is right as long as nothing wrong is said about it.
      Score: planted + wrong ? (2 * found) / (found + planted + wrong) : 1,
      "Bugs found": share(found, planted),
      "Findings right": share(grades.length - wrong, grades.length),
    },
    metrics: { bugs_found: found, false_alarms: wrong },
  };
}

/** How often a judge agrees with the grades that are known. */
export function judgeScores(findings: KnownFinding[], grades: Grade[]): SpanRecord {
  const agrees = findings.filter(({ known }, index) => {
    const { verdict, bugs = [] } = grades[index] ?? {};
    return known.bug === null ? verdict === "false" : bugs.includes(known.bug);
  });
  return { scores: { "Grades right": share(agrees.length, findings.length) } };
}

/** A model without a result has found nothing, and recognised nothing. */
export const noScores = (trial: TrialRun, test: ReviewCase, shortfall: Shortfall): SpanRecord => ({
  error: "no_result_" + shortfall,
  scores:
    trial.kind === "judges"
      ? { "Grades right": 0 }
      : test.bugs.length
        ? { Score: 0, "Bugs found": 0 }
        : {},
});

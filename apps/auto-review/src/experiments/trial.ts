/** One model reviews one test case, exactly as it would review a request. */

import { reviewDiff, type Effort, type LanguageModel, type ModelUsage } from "@af/core";
import { repositoryOf, type ReviewCase } from "@af/review-cases";
import type { FindingSeverity, OmittedFile } from "../notes";
import { reviewableChange, reviewRequest } from "../reviewer";
import type { Graded } from "./judge";

export interface TrialReview {
  overview: string;
  findings: (Graded & { severity: FindingSeverity; fix: string })[];
  /** Findings that the reviewer dropped itself, after its second look. */
  refuted: number;
  omitted: OmittedFile[];
  /** How much of the change it was given to read, from 0 to 1. */
  shown: number;
  /** The files that it opened besides. */
  read: string[];
  usage: ModelUsage;
}

const size = (files: { lines: { old: number | null; new: number | null }[] }[]) =>
  files.reduce((sum, { lines }) => sum + lines.filter((line) => !line.old || !line.new).length, 0);

export async function reviewCase(
  test: ReviewCase,
  {
    number,
    ...run
  }: {
    model: LanguageModel;
    effort?: Effort;
    signal: AbortSignal;
    /** Of the request. Another one for each trial, or the provider knows the whole text already. */
    number: number;
  },
): Promise<TrialReview> {
  const { title, description, author, branch } = test.request;
  const diff = reviewDiff(test.changes, { agent: true });
  const { access, read } = repositoryOf(test.after);
  const outcome = await reviewRequest({
    ...run,
    request: {
      provider: "gitlab",
      number,
      title,
      description,
      author,
      sourceBranch: branch,
      targetBranch: "main",
    },
    diff,
    repository: access,
    base: repositoryOf(test.before).access,
    earlier: [],
    reviewed: {},
  });
  if (!outcome) throw new Error(`Nothing in ${test.id} can be reviewed.`);
  const { overview, findings, refuted, omitted, usage } = outcome;
  return {
    overview,
    refuted,
    omitted,
    usage,
    findings: findings.map(({ severity, title, problem, fix, path, line }) => ({
      severity,
      title,
      problem,
      fix,
      path,
      line,
    })),
    shown: size(reviewableChange(diff).files) / Math.max(1, size(diff.files)),
    read: [...read].sort(),
  };
}

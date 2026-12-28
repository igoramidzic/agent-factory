/** What is recorded of reviews, for a deployment that sends traces to Braintrust. */

import { amendSpan, isTracing, type SpanOptions } from "@af/core";
import type { FindingSeverity } from "./notes";
import type { FeedbackLook, ReviewRun, ReviewStore } from "./store";

const NAME = "Review";
/** One for each commit that is reviewed. A review that is tried again goes on with it. */
const reviewTrace = (id: string, sha: string) => `review:${id}:${sha}`;
export const share = (part: number, all: number): number | null => (all ? part / all : null);

const aboutRequest = ({ project, number, provider }: ReviewRun | FeedbackLook) => ({
  repository: project,
  request: number,
  provider,
});

export const reviewSpan = (
  run: ReviewRun,
  { facts, ...options }: Omit<SpanOptions, "name" | "type" | "trace">,
): SpanOptions => ({
  name: NAME,
  type: "task",
  trace: reviewTrace(run.id, run.headSha),
  ...options,
  facts: {
    ...aboutRequest(run),
    commit: run.headSha,
    attempt: run.attempts,
    ...facts,
  },
});

export function countSeverities(findings: { severity: FindingSeverity }[]) {
  const of = (wanted: FindingSeverity) =>
    findings.filter(({ severity }) => severity === wanted).length;
  return { high: of("high"), medium: of("medium"), low: of("low") };
}

/** Part of the trace of the last review, whose findings it is about. */
export const settleSpan = (look: FeedbackLook, findings: number): SpanOptions => ({
  name: "Settle what became of findings",
  type: "function",
  ...(look.reviewedSha && { trace: reviewTrace(look.id, look.reviewedSha), key: "settle" }),
  facts: { ...aboutRequest(look), findings },
});

/**
 * How people took what the reviewer wrote on a request, on the trace of its last review. It is read
 * again for a week, and each time takes the place of what was known before.
 */
export async function traceOutcome(store: ReviewStore, look: FeedbackLook): Promise<void> {
  if (!isTracing() || !look.reviewedSha) return;
  const { findings, fixed, agreed, rejected, good, bad, ended } = await store.outcome(look.id);
  if (!findings && !good && !bad) return;
  amendSpan({
    name: NAME,
    type: "task",
    trace: reviewTrace(look.id, look.reviewedSha),
    facts: { request_ended: ended },
    scores: {
      "Findings accepted": share(fixed + agreed, fixed + agreed + rejected),
      // Until then every one of them can still be fixed.
      "Findings fixed": ended === "merged" ? share(fixed, findings) : null,
      Reactions: share(good, good + bad),
    },
  });
}

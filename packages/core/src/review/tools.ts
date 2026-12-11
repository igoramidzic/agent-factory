import type { FinishTool } from "../agent/loop";
import {
  authorSubmissionSchema,
  reviewSubmissionSchema,
  type AuthorSubmission,
  type ReviewSubmission,
} from "./protocol";

export const submitWork: FinishTool<AuthorSubmission> = {
  name: "submit_work",
  schema: authorSubmissionSchema,
  description: [
    "Finish your turn as author. Call this once, when the change is complete and you have run the checks.",
    "title: a pull request title, imperative mood, under 70 characters.",
    "summary: what changed and why, for a human reviewer, in a few sentences or bullets.",
    "testing: which checks you ran and what they showed. Say so plainly if something fails or was not run.",
    "responses: one entry for every open finding you were given, with action `fixed` (say what you changed) or `disputed` (say why the finding is wrong or out of scope). Empty when there were no findings.",
  ].join("\n"),
};

export const submitReview: FinishTool<ReviewSubmission> = {
  name: "submit_review",
  schema: reviewSubmissionSchema,
  description: [
    "Finish your review. Call this once.",
    "verdict: `approve` only if you raise no blocker or major finding and leave none open.",
    "summary: your overall assessment in a few sentences.",
    "findings: new problems only. severity is one of blocker (wrong, unsafe, or breaks the task), major (a real defect or missing piece a careful human reviewer would insist on), minor (worth fixing, not worth blocking), nit (style or preference). Give file and line when the finding is about specific code, otherwise null. detail must state the evidence. suggestion is a concrete fix or null.",
    "prior_findings: your ruling on every finding listed as open: `resolved` (fixed), `conceded` (the author's rebuttal is right, you withdraw it), or `still_open` (not fixed, or the rebuttal does not hold; say why). Empty on a first review.",
  ].join("\n"),
};

// ---------------------------------------------------------------------------
// Submissions written as a file by an agent CLI. A model that fills in a tool call
// is held to the schema by the provider; one that writes JSON by hand leaves out
// what it has nothing to say for. These put back the fields that have an obvious
// empty value, so that only a real mistake fails validation.
// ---------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function normalizeAuthorSubmission(raw: unknown): unknown {
  const submission = record(raw);
  if (!submission) return raw;
  return {
    ...submission,
    title: submission["title"] ?? "",
    testing: submission["testing"] ?? "Not reported.",
    responses: list(submission["responses"]),
  };
}

export function normalizeReviewSubmission(raw: unknown): unknown {
  const submission = record(raw);
  if (!submission) return raw;
  return {
    ...submission,
    findings: list(submission["findings"]).map((entry) => {
      const finding = record(entry);
      if (!finding) return entry;
      return {
        ...finding,
        file: finding["file"] ?? null,
        line: Number.isInteger(finding["line"]) ? finding["line"] : null,
        suggestion: finding["suggestion"] ?? null,
      };
    }),
    prior_findings: list(submission["prior_findings"]),
  };
}

/** What stands in for a submission when the author did the work and never wrote one. */
export function authorSubmissionFromText(text: string): AuthorSubmission {
  return {
    title: "",
    summary: text.trim() || "The author finished without saying what it did.",
    testing: "Not reported.",
    responses: [],
  };
}

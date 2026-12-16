import type { FinishTool } from "../agent/loop";
import { isCommitType, parseTitle } from "../pipeline/conventional";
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
    "type: the Conventional Commits type of this turn's change: feat (new behaviour), fix (a bug), docs, style, refactor (no behaviour change), perf, test, build, ci, chore or revert.",
    "scope: the area changed, one short lower-case word (a package, module or folder), or null when the change spans several. Follow the repository's own commit convention for scopes if it has one.",
    "title: the subject line only, without the type, scope or ticket (the pipeline adds them): imperative mood, lower case, no trailing period, under 60 characters. Example: `add retry to uploads`.",
    "summary: what changed, for a human reviewer who skims: one to three short bullets. Say what, not how; the diff shows how.",
    "testing: which checks you ran and what they showed. Say so plainly if something fails or was not run.",
    "decisions: the choices that shaped the change and a reviewer should know about, each with why you made it: where you chose between approaches, deviated from the obvious fix, assumed something the task did not say, or left something out. Not a list of edits. At most five; empty when nothing was a real choice. severity is how much it matters if the decision is wrong: low (easy to change, little effect), medium (affects behaviour or other code), high (security, data, public interfaces, money, or hard to undo). Give file and line (in the changed file, as it is now) when the decision is about specific code.",
    "questions: decisions that are the requester's to make and that you could not settle from the task or the code, such as product behaviour, naming that others depend on, or a trade-off between two reasonable options. Do not ask what you can find out yourself. For each, go ahead with the most reasonable option, say which in `assumed`, and list the options. Give file and line where the choice shows in the code. Each becomes a comment thread on that line of the merge request. Usually empty.",
    "thread_replies: when you were given comments from the merge request, one reply for each thread you were given, by its label (T1, T2, ...): what you did about it, or your answer, in a sentence or two. done is true when the comment is fully dealt with. Empty when you were given none.",
    "responses: one entry for every open finding you were given, with action `fixed` (say what you changed) or `disputed` (say why the finding is wrong or out of scope). Describe the resulting behavior and its reason in neutral language. Do not write in the first person. Empty when there were no findings.",
  ].join("\n"),
};

export const submitReview: FinishTool<ReviewSubmission> = {
  name: "submit_review",
  schema: reviewSubmissionSchema,
  description: [
    "Finish your review. Call this once.",
    "verdict: `approve` only if you raise no blocker or major finding and leave none open.",
    "summary: your overall assessment in a few sentences.",
    "findings: new problems only. severity is one of blocker (wrong, unsafe, or breaks the task), major (a real defect or missing piece a careful human reviewer would insist on), minor (worth fixing, not worth blocking), nit (style or preference). Give file and line when the finding is about specific code, otherwise null. detail must state the evidence. suggestion is a concrete fix or null. Describe the behavior and the fix without first-person narration.",
    "decision: for each new blocker or major finding and each still_open blocking finding, ask one short yes/no question about the specific behavior the requester must choose. Ask about the result a user should see, never whether to require a change, fix a finding, or side with a person. If the title already asks that question, reuse it verbatim. Start one answer with 'Yes,' and the other with 'No,'. State the exact outcome in a short, parallel phrase. For boundaries give the first qualifying value on each side when the units are known. For example, for orders priced in cents, 'Should a $50 order ship free?' can offer 'Yes, free shipping starts at $50.00.' and 'No, free shipping starts at $50.01.' Start detail with one short, neutral sentence explaining the conflict or edge case that makes the question necessary. It appears under the question. Put technical evidence on subsequent lines. Omit file names, agent roles and repeated answers from the opening sentence. The accept answer must match the current diff and the fix answer the proposed change, whichever is Yes. Write both options from the perspective of the product or customer. Never use first-person language (I, me, my, we, us, our), agent names, roles, generic actions, or invented facts. Recheck against the latest code. Use null for other findings or if you cannot describe the alternatives accurately.",
    "prior_findings: your ruling on every finding listed as open: `resolved` (fixed), `conceded` (the author's rebuttal is right, you withdraw it), or `still_open` (not fixed, or the rebuttal does not hold; say why). Empty on a first review.",
    "approval: whether this change, as it stands after your review, could be merged without a human reading it. recommendation `auto_approve` only when all of these hold: the change is small and easy to follow; its effect is narrow and easy to undo; it is covered by checks that pass; nothing in it touches security, sign-in or permissions, secrets, data or schema migrations, money, public or shared interfaces, dependencies, build or deployment configuration, or concurrency; the author left no question for the requester; and no finding is open. Typical candidates: docs and comments, typo or copy fixes, a test added, a small bug fix with a test, a small self-contained helper. Otherwise `human_review`. risk is the change's overall risk (low, medium, high). reason: one sentence that names what decided it.",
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

/** File and line as null where the agent left them out. */
function located(entry: unknown): unknown {
  const value = record(entry);
  if (!value) return entry;
  return {
    ...value,
    file: value["file"] ?? null,
    line: Number.isInteger(value["line"]) ? value["line"] : null,
  };
}

export function normalizeAuthorSubmission(raw: unknown): unknown {
  const submission = record(raw);
  if (!submission) return raw;
  const title = typeof submission["title"] === "string" ? submission["title"] : "";
  const parsed = parseTitle(title);
  const type = typeof submission["type"] === "string" ? submission["type"].toLowerCase() : null;
  return {
    ...submission,
    type: isCommitType(type) ? type : (parsed.type ?? "chore"),
    scope: submission["scope"] ?? parsed.scope,
    title,
    testing: submission["testing"] ?? "Not reported.",
    decisions: list(submission["decisions"]).map((entry) => {
      const decision = located(entry);
      const value = record(decision);
      return value
        ? { ...value, why: value["why"] ?? "", severity: value["severity"] ?? "medium" }
        : decision;
    }),
    questions: list(submission["questions"]).map((entry) => {
      const question = located(entry);
      const value = record(question);
      return value
        ? { ...value, options: list(value["options"]), assumed: value["assumed"] ?? "" }
        : question;
    }),
    thread_replies: list(submission["thread_replies"]).map((entry) => {
      const reply = record(entry);
      return reply ? { ...reply, done: reply["done"] ?? false } : entry;
    }),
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
    approval: submission["approval"] ?? {
      recommendation: "human_review",
      risk: "medium",
      reason: "The reviewer gave no recommendation.",
    },
  };
}

/** What stands in for a submission when the author did the work and never wrote one. */
export function authorSubmissionFromText(text: string): AuthorSubmission {
  return {
    type: "chore",
    scope: null,
    title: "",
    summary: text.trim() || "The author finished without saying what it did.",
    testing: "Not reported.",
    decisions: [],
    questions: [],
    thread_replies: [],
    responses: [],
  };
}

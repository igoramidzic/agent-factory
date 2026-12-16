/**
 * The adversarial review protocol, as pure functions over a ledger of findings.
 *
 * Roles
 *   author    makes the change, then must answer every open finding: fix it or dispute it.
 *   reviewer  a fresh-context critic; raises findings with a severity and rules on the
 *             author's answers (resolved / conceded / still open).
 *   verifier  not an agent: the pipeline itself, raising a finding when a lint or test
 *             command that passed on the base commit fails on the change.
 *   user      the requester, who settles whatever the two agents cannot.
 *
 * Rules
 *   - Only `blocker` and `major` findings block. `minor` and `nit` are recorded in the PR.
 *   - Agreement means no open blocking finding. The reviewer's verdict word is advisory;
 *     the ledger decides, so "approve, but here is a blocker" does not pass and
 *     "request changes" over nits does not stall.
 *   - Silence is not assent: an open finding the reviewer does not rule on stays open.
 *   - A verifier finding closes only when the command passes, or when the user accepts it.
 *   - The loop stops early on stalemate: every remaining blocking finding has been
 *     disputed by the author and re-affirmed by the reviewer. More rounds cannot help.
 *   - At the round limit, or on stalemate, the open blocking findings go to the user.
 */

import { z } from "zod";
import {
  reviewDecisionPrompt,
  type DecisionPrompt,
  type FindingDecision,
  type InputAnswer,
  type InputOption,
} from "../domain";
import { COMMIT_TYPES } from "../pipeline/conventional";

export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];
const BLOCKING: readonly Severity[] = ["blocker", "major"];

export const findingStatusSchema = z.enum([
  "open",
  /** Reviewer (or a passing check) confirmed the fix. */
  "resolved",
  /** Reviewer accepted the author's rebuttal and withdrew the finding. */
  "conceded",
  /** User sided with the author: ship as is. */
  "accepted_by_user",
  /** User sided with the reviewer: the author must fix it. */
  "fix_ordered",
]);
export type FindingStatus = z.infer<typeof findingStatusSchema>;

const decisionPromptSchema = z.object({
  question: z.string().trim().min(1),
  accept: z.string().trim().min(1),
  fix: z.string().trim().min(1),
});

export const findingSchema = z.object({
  id: z.string(),
  /** Review round in which it was raised (1-based). */
  round: z.number().int(),
  raisedBy: z.enum(["reviewer", "verifier"]),
  severity: z.enum(SEVERITIES),
  title: z.string(),
  detail: z.string(),
  file: z.string().nullable(),
  line: z.number().int().nullable(),
  suggestion: z.string().nullable(),
  status: findingStatusSchema,
  decisionPrompt: decisionPromptSchema.nullish(),
  /** For verifier findings: the command that must pass. */
  command: z.string().nullable(),
  /** The author's most recent answer. */
  authorResponse: z
    .object({
      afterRound: z.number().int(),
      action: z.enum(["fixed", "disputed"]),
      note: z.string(),
    })
    .nullable(),
  /** The reviewer's most recent ruling on the author's answer. */
  reviewerRuling: z
    .object({
      round: z.number().int(),
      status: z.enum(["resolved", "conceded", "still_open"]),
      note: z.string(),
    })
    .nullable(),
  /** How many times the reviewer re-affirmed this finding over an author dispute. */
  disputesOverruled: z.number().int(),
  userDecision: z
    .object({ decision: z.enum(["fix", "accept"]), note: z.string().nullable() })
    .nullable(),
});
export type Finding = z.infer<typeof findingSchema>;

export const reviewRoundSchema = z.object({
  round: z.number().int(),
  verdict: z.enum(["approve", "request_changes"]),
  summary: z.string(),
  newFindingIds: z.array(z.string()),
  rulings: z.array(
    z.object({
      findingId: z.string(),
      status: z.enum(["resolved", "conceded", "still_open"]),
      note: z.string(),
    }),
  ),
  /** True for the non-blocking confirmation pass after a user decision. */
  advisory: z.boolean(),
  reviewerModel: z.string(),
  /** Absent on rounds recorded before the reviewer was asked. */
  approval: z
    .lazy(() => approvalSchema)
    .nullable()
    .default(null),
});
export type ReviewRound = z.infer<typeof reviewRoundSchema>;

// ---------------------------------------------------------------------------
// What the agents submit (also the tool input schemas; see ./tools.ts)
// ---------------------------------------------------------------------------

export const LEVELS = ["low", "medium", "high"] as const;
export type Level = (typeof LEVELS)[number];

/**
 * The reviewer's call on whether a person needs to look at the change at all.
 * Nothing acts on it yet: it is recorded, to learn whether the agent tells the
 * changes that could merge unreviewed from the ones that could not.
 */
export const approvalSchema = z.object({
  recommendation: z.enum(["auto_approve", "human_review"]),
  risk: z.enum(LEVELS),
  reason: z.string(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const reviewSubmissionSchema = z.object({
  verdict: z.enum(["approve", "request_changes"]),
  summary: z.string(),
  findings: z.array(
    z.object({
      decision: decisionPromptSchema.nullable().default(null),
      severity: z.enum(SEVERITIES),
      title: z.string(),
      detail: z.string(),
      file: z.string().nullable(),
      line: z.number().int().nullable(),
      suggestion: z.string().nullable(),
    }),
  ),
  prior_findings: z.array(
    z.object({
      decision: decisionPromptSchema.nullable().default(null),
      id: z.string(),
      status: z.enum(["resolved", "conceded", "still_open"]),
      note: z.string(),
    }),
  ),
  approval: approvalSchema.default({
    recommendation: "human_review",
    risk: "medium",
    reason: "The reviewer gave no recommendation.",
  }),
});
export type ReviewSubmission = z.infer<typeof reviewSubmissionSchema>;

/** A choice the author made that a reviewer should know about, and why. */
export const decisionSchema = z.object({
  decision: z.string(),
  why: z.string(),
  /** How much it matters if the decision is wrong. */
  severity: z.enum(LEVELS),
  file: z.string().nullable(),
  line: z.number().int().nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** A choice that is the requester's to make. The author went ahead with `assumed`. */
export const questionSchema = z.object({
  question: z.string(),
  options: z.array(z.string()),
  assumed: z.string(),
  file: z.string().nullable(),
  line: z.number().int().nullable(),
});
export type Question = z.infer<typeof questionSchema>;

export const authorSubmissionSchema = z.object({
  // The JSON schema the model is given still lists every field as required
  // (z.toJSONSchema describes the output); the defaults only let older and
  // hand-written submissions through.
  type: z.enum(COMMIT_TYPES).default("chore"),
  scope: z.string().nullable().default(null),
  title: z.string(),
  summary: z.string(),
  testing: z.string(),
  decisions: z.array(decisionSchema).default([]),
  questions: z.array(questionSchema).default([]),
  /** Answers to comments on the pull request, by the label the prompt gave each thread. */
  thread_replies: z
    .array(z.object({ thread: z.string(), reply: z.string(), done: z.boolean() }))
    .default([]),
  responses: z.array(
    z.object({
      finding_id: z.string(),
      action: z.enum(["fixed", "disputed"]),
      note: z.string(),
    }),
  ),
});
export type AuthorSubmission = z.infer<typeof authorSubmissionSchema>;

// ---------------------------------------------------------------------------
// Ledger operations
// ---------------------------------------------------------------------------

export function isBlocking(finding: Finding): boolean {
  return (
    BLOCKING.includes(finding.severity) &&
    (finding.status === "open" || finding.status === "fix_ordered")
  );
}

/** Findings the author still has to answer. */
export function openFindings(ledger: readonly Finding[]): Finding[] {
  return ledger.filter((f) => f.status === "open" || f.status === "fix_ordered");
}

export function blockingFindings(ledger: readonly Finding[]): Finding[] {
  return ledger.filter(isBlocking);
}

/** Record the author's answers given after review round `afterRound`. */
export function applyAuthorResponses(
  ledger: readonly Finding[],
  afterRound: number,
  responses: AuthorSubmission["responses"],
): Finding[] {
  const byId = new Map(responses.map((r) => [r.finding_id, r]));
  return ledger.map((finding) => {
    const response = byId.get(finding.id);
    if (!response || (finding.status !== "open" && finding.status !== "fix_ordered")) {
      return finding;
    }
    // A user order or a failing check cannot be argued away: a "dispute" there is
    // recorded as given, and the finding simply stays open.
    return {
      ...finding,
      authorResponse: { afterRound, action: response.action, note: response.note },
    };
  });
}

/** Apply one reviewer submission. Returns the new ledger and the round record. */
export function applyReview(
  ledger: readonly Finding[],
  round: number,
  submission: ReviewSubmission,
  meta: { reviewerModel: string; advisory?: boolean },
): { ledger: Finding[]; record: ReviewRound } {
  const rulings = new Map(submission.prior_findings.map((r) => [r.id, r]));
  const appliedRulings: ReviewRound["rulings"] = [];

  const updated = ledger.map((finding): Finding => {
    if (finding.status !== "open" && finding.status !== "fix_ordered") return finding;
    const ruling = rulings.get(finding.id);
    if (!ruling) return finding; // silence is not assent
    // Only a passing command closes a verifier finding.
    if (finding.raisedBy === "verifier") return finding;

    appliedRulings.push({ findingId: finding.id, status: ruling.status, note: ruling.note });
    const reviewerRuling = { round, status: ruling.status, note: ruling.note };
    if (ruling.status === "still_open") {
      const overruled =
        finding.authorResponse?.action === "disputed" &&
        finding.authorResponse.afterRound === round - 1;
      return {
        ...finding,
        reviewerRuling,
        // A dispute can leave both alternatives intact. A claimed fix may have changed them.
        decisionPrompt:
          ruling.decision ??
          (finding.authorResponse?.action === "disputed" ? finding.decisionPrompt : null),
        disputesOverruled: finding.disputesOverruled + (overruled ? 1 : 0),
      };
    }
    return { ...finding, status: ruling.status, reviewerRuling };
  });

  const fresh = submission.findings.map((f, index): Finding => ({
    id: `R${round}-F${index + 1}`,
    round,
    raisedBy: "reviewer",
    severity: f.severity,
    title: f.title,
    detail: f.detail,
    file: f.file,
    line: f.line,
    suggestion: f.suggestion,
    decisionPrompt: f.decision,
    status: "open",
    command: null,
    authorResponse: null,
    reviewerRuling: null,
    disputesOverruled: 0,
    userDecision: null,
  }));

  return {
    ledger: [...updated, ...fresh],
    record: {
      round,
      verdict: submission.verdict,
      summary: submission.summary,
      newFindingIds: fresh.map((f) => f.id),
      rulings: appliedRulings,
      advisory: meta.advisory ?? false,
      reviewerModel: meta.reviewerModel,
      approval: submission.approval,
    },
  };
}

export interface CheckOutcome {
  command: string;
  passed: boolean;
  /** Failed on the untouched base commit too, so the change is not to blame. */
  failedOnBase: boolean;
  outputTail: string;
}

export function verifierFindingId(command: string): string {
  let hash = 0;
  for (const char of command) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `V-${hash.toString(36)}`;
}

/**
 * Keep verifier findings in step with the latest run: open one for each newly failing
 * command, resolve one when its command passes again.
 */
export function syncVerifierFindings(
  ledger: readonly Finding[],
  round: number,
  checks: readonly CheckOutcome[],
): Finding[] {
  const result = [...ledger];
  for (const check of checks) {
    const id = verifierFindingId(check.command);
    const index = result.findIndex((f) => f.id === id);
    const existing = index >= 0 ? result[index] : undefined;
    const failing = !check.passed && !check.failedOnBase;

    if (failing && !existing) {
      result.push({
        id,
        round,
        raisedBy: "verifier",
        severity: "blocker",
        title: `Check fails: ${check.command}`,
        detail: `\`${check.command}\` passed on the base commit and fails with this change.\n\n${check.outputTail}`,
        file: null,
        line: null,
        suggestion: null,
        status: "open",
        command: check.command,
        authorResponse: null,
        reviewerRuling: null,
        disputesOverruled: 0,
        userDecision: null,
      });
    } else if (failing && existing && existing.status === "resolved") {
      result[index] = { ...existing, status: "open" };
    } else if (
      !failing &&
      existing &&
      (existing.status === "open" || existing.status === "fix_ordered")
    ) {
      result[index] = { ...existing, status: "resolved" };
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Convergence
// ---------------------------------------------------------------------------

export type Assessment =
  | { outcome: "agreed" }
  | { outcome: "revise"; blocking: Finding[] }
  | { outcome: "escalate"; reason: "round_limit" | "stalemate"; blocking: Finding[] };

/** A blocking finding that further author/reviewer rounds cannot settle. */
function isDeadlocked(finding: Finding): boolean {
  if (finding.raisedBy === "verifier") return false;
  return finding.disputesOverruled >= 1 && finding.authorResponse?.action === "disputed";
}

/** Decide what happens after review round `round` has been applied to the ledger. */
export function assess(ledger: readonly Finding[], round: number, maxRounds: number): Assessment {
  const blocking = blockingFindings(ledger);
  if (blocking.length === 0) return { outcome: "agreed" };
  if (blocking.every(isDeadlocked)) return { outcome: "escalate", reason: "stalemate", blocking };
  if (round >= maxRounds) return { outcome: "escalate", reason: "round_limit", blocking };
  return { outcome: "revise", blocking };
}

// ---------------------------------------------------------------------------
// Escalation to the user
// ---------------------------------------------------------------------------

export const ESCALATION_OPTIONS = {
  fixAll: "fix_all",
  acceptAll: "accept_all",
  abandon: "abandon",
} as const;

export interface EscalationDetails {
  reason: "round_limit" | "stalemate";
  round: number;
  disagreements: {
    findingId: string;
    severity: Severity;
    raisedBy: Finding["raisedBy"];
    title: string;
    location: string | null;
    reviewerPosition: string;
    authorPosition: string;
    decisionPrompt?: DecisionPrompt;
  }[];
}

export function buildEscalation(
  blocking: readonly Finding[],
  reason: "round_limit" | "stalemate",
  round: number,
): { question: string; options: InputOption[]; details: EscalationDetails } {
  const disagreements = blocking.map((f) => ({
    findingId: f.id,
    severity: f.severity,
    raisedBy: f.raisedBy,
    title: f.title,
    location: f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : null,
    decisionPrompt: reviewDecisionPrompt(
      f.decisionPrompt,
      f.title,
      f.detail,
      f.authorResponse?.note ?? "",
      f.raisedBy === "verifier",
      f.suggestion,
    ),
    reviewerPosition: [f.detail, f.reviewerRuling?.note].filter(Boolean).join("\n\nLatest: "),
    authorPosition: f.authorResponse
      ? `${f.authorResponse.action === "disputed" ? "Disputes it" : "Says it is fixed"}: ${f.authorResponse.note}`
      : "No answer yet.",
  }));

  const why =
    reason === "stalemate"
      ? `The author and reviewer are deadlocked after ${round} review round(s).`
      : `The review hit its limit of ${round} round(s) without agreement.`;
  const lines = disagreements.flatMap((d) => [
    `${d.findingId} [${d.severity}] ${d.title}${d.location ? ` (${d.location})` : ""}`,
    `  ${d.raisedBy === "verifier" ? "Check" : "Reviewer"}: ${firstLine(d.reviewerPosition)}`,
    `  Author: ${firstLine(d.authorPosition)}`,
  ]);
  const question = [
    why,
    `${disagreements.length} point(s) need your decision:`,
    "",
    ...lines,
    "",
    "Decide each one (fix = side with the reviewer, accept = ship as is), or pick an option for all.",
  ].join("\n");

  return {
    question,
    options: [
      {
        id: ESCALATION_OPTIONS.fixAll,
        label: "Fix all",
        description: "Side with the reviewer: the author must fix every point.",
      },
      {
        id: ESCALATION_OPTIONS.acceptAll,
        label: "Accept all",
        description: "Side with the author: open the PR as is, with the points recorded.",
      },
      {
        id: ESCALATION_OPTIONS.abandon,
        label: "Abandon",
        description: "Cancel the task. No PR is opened.",
      },
    ],
    details: { reason, round, disagreements },
  };
}

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim().length > 0) ?? "";
  return line.length > 240 ? `${line.slice(0, 237)}...` : line;
}

export type EscalationResolution =
  | { kind: "abandon" }
  | {
      kind: "decided";
      ledger: Finding[];
      decisions: FindingDecision[];
      instructions: string | null;
    };

/** Returns a message when the answer cannot be applied to this escalation. */
export function validateEscalationAnswer(
  details: EscalationDetails,
  answer: InputAnswer,
): string | null {
  const ids = new Set(details.disagreements.map((d) => d.findingId));
  if (answer.choice !== undefined) {
    const valid: string[] = Object.values(ESCALATION_OPTIONS);
    if (!valid.includes(answer.choice)) return `Unknown option "${answer.choice}".`;
    return null;
  }
  if (answer.decisions && answer.decisions.length > 0) {
    for (const decision of answer.decisions) {
      if (!ids.has(decision.findingId)) return `Unknown finding "${decision.findingId}".`;
    }
    const decided = new Set(answer.decisions.map((d) => d.findingId));
    const missing = [...ids].filter((id) => !decided.has(id));
    if (missing.length > 0) return `No decision given for: ${missing.join(", ")}.`;
    return null;
  }
  if (answer.text && answer.text.trim().length > 0) return null;
  return "Give an option, a decision per finding, or instructions as text.";
}

/**
 * Apply the user's answer. Free text with no option or decisions is treated as
 * binding instructions to the author, with every disputed point ordered fixed.
 */
export function resolveEscalation(
  ledger: readonly Finding[],
  answer: InputAnswer,
): EscalationResolution {
  if (answer.choice === ESCALATION_OPTIONS.abandon) return { kind: "abandon" };

  const blocking = blockingFindings(ledger);
  const explicit = new Map((answer.decisions ?? []).map((d) => [d.findingId, d]));
  const fallback: "fix" | "accept" =
    answer.choice === ESCALATION_OPTIONS.acceptAll ? "accept" : "fix";

  const decisions: FindingDecision[] = blocking.map((finding) => {
    const given = explicit.get(finding.id);
    return given ?? { findingId: finding.id, decision: fallback };
  });
  const byId = new Map(decisions.map((d) => [d.findingId, d]));

  const updated = ledger.map((finding): Finding => {
    const decision = byId.get(finding.id);
    if (!decision) return finding;
    return {
      ...finding,
      status: decision.decision === "fix" ? "fix_ordered" : "accepted_by_user",
      userDecision: { decision: decision.decision, note: decision.note ?? null },
    };
  });

  const text = answer.text?.trim();
  return {
    kind: "decided",
    ledger: updated,
    decisions,
    instructions: text && text.length > 0 ? text : null,
  };
}

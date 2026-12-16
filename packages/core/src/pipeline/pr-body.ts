/**
 * What the factory writes on a pull request: its description, and the comments
 * in its threads.
 *
 * The description is for skimming: what changed, the decisions that shaped it
 * and why, what the requester still has to decide, whether it could have merged
 * without a human, and the checks. The review rounds and the original request are
 * folded away. The conversation after it opened (each follow-up and the answer to
 * it, questions on lines of the diff, replies to comments) lives in threads.
 */

import type { Repo, User } from "../domain";
import type { Approval, Decision, Finding, Level, Question, ReviewRound } from "../review/protocol";
import type { PipelineState } from "./state";

/** Marks every comment the factory writes, so it never reads its own words as a request. */
export const NOTE_MARKER = "<!-- af:note -->";

export function markNote(body: string): string {
  return `${body}\n\n${NOTE_MARKER}`;
}

export function isOwnNote(body: string): boolean {
  return body.includes(NOTE_MARKER);
}

const LEVEL_BADGE: Record<Level, string> = {
  low: "🟢 Low",
  medium: "🟡 Medium",
  high: "🔴 High",
};

function at(file: string | null, line: number | null): string {
  return file ? `\`${file}${line ? `:${line}` : ""}\`` : "";
}

function where(finding: Finding): string {
  const place = at(finding.file, finding.line);
  return place ? ` (${place})` : "";
}

function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function outcomeOf(finding: Finding): string {
  switch (finding.status) {
    case "resolved":
      return "resolved";
    case "conceded":
      return "withdrawn by the reviewer";
    case "accepted_by_user":
      return "accepted as is by the requester";
    case "fix_ordered":
      return "fix ordered by the requester; not confirmed by the reviewer";
    case "open":
      return finding.severity === "blocker" || finding.severity === "major"
        ? "**open**"
        : "open (non-blocking)";
  }
}

function renderFinding(finding: Finding): string[] {
  const lines = [
    `- **${finding.id}** \`${finding.severity}\` ${finding.title}${where(finding)} — ${outcomeOf(finding)}`,
  ];
  const detail = finding.detail.trim().split("\n")[0];
  if (detail)
    lines.push(`  - ${finding.raisedBy === "verifier" ? "Check" : "Reviewer"}: ${detail}`);
  if (finding.authorResponse) {
    lines.push(
      `  - Author (${finding.authorResponse.action}): ${finding.authorResponse.note.trim()}`,
    );
  }
  if (finding.reviewerRuling) {
    lines.push(
      `  - Reviewer, round ${finding.reviewerRuling.round} (${finding.reviewerRuling.status.replace("_", " ")}): ${finding.reviewerRuling.note.trim()}`,
    );
  }
  return lines;
}

function renderRound(round: ReviewRound, findings: readonly Finding[]): string[] {
  const raised = findings.filter((finding) => round.newFindingIds.includes(finding.id));
  const title = `Round ${round.round}${round.advisory ? " (confirmation after the requester's decision)" : ""}: ${round.verdict === "approve" ? "approve" : "request changes"}`;
  const lines = [`**${title}**`, "", round.summary.trim(), ""];
  if (raised.length > 0) {
    lines.push("New findings:", ...raised.flatMap(renderFinding), "");
  }
  if (round.rulings.length > 0) {
    lines.push(
      "Rulings on earlier findings:",
      ...round.rulings.map(
        (ruling) =>
          `- ${ruling.findingId}: ${ruling.status.replace("_", " ")} — ${ruling.note.trim()}`,
      ),
      "",
    );
  }
  return lines;
}

function details(summary: string, body: string): string {
  return `<details><summary>${summary}</summary>\n\n${body.trim()}\n\n</details>`;
}

/** The author's summary for a turn: recorded when the turn ended, or the one in progress. */
function summaryOfTurn(state: PipelineState, turn: number): string {
  const recorded = state.history.find((entry) => entry.turn === turn)?.summary.trim();
  if (recorded) return recorded;
  return turn === state.turn ? (state.author?.summary.trim() ?? "") : "";
}

function checkResult(check: PipelineState["checks"][number]): string {
  return check.passed
    ? "passed"
    : check.failedOnBase
      ? "fails (also fails on the base branch)"
      : check.timedOut
        ? "**timed out**"
        : `**fails** (exit ${check.exitCode})`;
}

function checkIcon(check: PipelineState["checks"][number]): string {
  return check.passed ? "✅" : check.failedOnBase ? "⚠️" : "❌";
}

function renderChecks(state: PipelineState): string {
  if (state.checks.length === 0) {
    return "_No lint or test commands were configured or detected, so none ran._";
  }
  return [
    "| | Check | Result |",
    "| --- | --- | --- |",
    ...state.checks.map(
      (check) => `| ${checkIcon(check)} | \`${check.command}\` | ${checkResult(check)} |`,
    ),
  ].join("\n");
}

export function renderDecision(decision: Decision): string {
  const place = at(decision.file, decision.line);
  const why = decision.why.trim();
  return `- ${LEVEL_BADGE[decision.severity]} · **${decision.decision.trim()}**${why ? ` ${why}` : ""}${place ? ` (${place})` : ""}`;
}

function renderQuestionLine(question: Question): string {
  const place = at(question.file, question.line);
  return `- ❓ **${question.question.trim()}**${question.assumed.trim() ? ` For now: ${question.assumed.trim()}` : ""}${place ? ` (thread on ${place})` : " (thread below)"}`;
}

/** How this turn's review went, in a sentence. */
export function describeTurnReview(state: PipelineState): string {
  const rounds = state.rounds.filter((round) => round.round > state.turnStartRound);
  if (rounds.length === 0) return "No review was needed for this update.";
  const blocking = rounds.filter((round) => !round.advisory).length;
  const escalated = state.escalation !== null && state.escalation.round > state.turnStartRound;
  return escalated
    ? `Escalated to the requester after ${blocking} review round(s); published on their decision.`
    : `Author and reviewer agreed after ${blocking} review round(s).`;
}

export function describeOutcome(state: PipelineState): string {
  const blocking = state.rounds.filter((round) => !round.advisory).length;
  if (state.escalation) {
    const reason =
      state.escalation.reason === "stalemate"
        ? "the author and reviewer were deadlocked"
        : "the round limit was reached";
    return `Escalated to the requester after ${blocking} round(s) because ${reason}; opened on their decision.`;
  }
  return `Author and reviewer agreed after ${blocking} round(s).`;
}

function leftoverFindings(state: PipelineState): Finding[] {
  return state.findings.filter(
    (finding) =>
      finding.status === "open" ||
      finding.status === "fix_ordered" ||
      finding.status === "accepted_by_user",
  );
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export interface ApprovalAssessment {
  /** What the reviewer agent recommended in its last round; null when no review ran. */
  agent: Approval | null;
  /** Reasons a person has to look whatever the agent said. */
  holds: string[];
  /** auto_approve only when the agent said so and nothing holds it. */
  verdict: Approval["recommendation"];
}

/**
 * Whether the change could merge without a human reading it. The reviewer agent
 * makes the call; the pipeline adds the facts that rule it out on their own.
 * Both are kept, so the agent's own calls can be measured. Nothing acts on this
 * yet.
 */
export function assessApproval(
  state: PipelineState,
  options: { thisTurn?: boolean } = {},
): ApprovalAssessment {
  // The whole change for the description; only this turn's review for its update.
  const since = options.thisTurn ? state.turnStartRound : 0;
  const agent =
    [...state.rounds].reverse().find((round) => round.round > since && round.approval !== null)
      ?.approval ?? null;
  const holds: string[] = [];
  const failing = state.checks.filter((check) => !check.passed && !check.failedOnBase);
  if (failing.length > 0) holds.push(`${failing.length} check(s) fail`);
  if (state.checks.length === 0) holds.push("no checks ran");
  const leftovers = leftoverFindings(state);
  if (leftovers.length > 0) holds.push(`${leftovers.length} review finding(s) left open`);
  if (state.escalation) holds.push("the agents disagreed and the requester decided");
  const questions = state.author?.questions.length ?? 0;
  if (questions > 0) holds.push(`${questions} question(s) for the requester`);
  const high = state.author?.decisions.filter((decision) => decision.severity === "high") ?? [];
  if (high.length > 0) holds.push(`${high.length} high-severity decision(s)`);
  if (!agent) holds.push("no review ran");
  return {
    agent,
    holds,
    verdict:
      agent?.recommendation === "auto_approve" && holds.length === 0
        ? "auto_approve"
        : "human_review",
  };
}

function renderApproval(assessment: ApprovalAssessment): string {
  const verdict =
    assessment.verdict === "auto_approve"
      ? "🤖 Could merge without a human review"
      : "👀 Needs a human review";
  const lines = [
    `**${verdict}**${assessment.agent ? ` · risk ${LEVEL_BADGE[assessment.agent.risk]}` : ""}`,
    "",
  ];
  if (assessment.agent) {
    const call =
      assessment.agent.recommendation === "auto_approve" ? "auto-approve" : "human review";
    lines.push(`- Reviewer agent: ${call}. ${assessment.agent.reason.trim()}`);
  }
  if (assessment.holds.length > 0) {
    lines.push(`- Held for a human by the pipeline: ${assessment.holds.join("; ")}.`);
  }
  lines.push("", "_Recorded only: nothing merges on its own yet._");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// The description
// ---------------------------------------------------------------------------

export function renderPullRequestBody(input: {
  taskId: string;
  prompt: string;
  repo: Repo;
  requester: User;
  state: PipelineState;
  skippedPaths: readonly string[];
}): string {
  const { state } = input;
  const sections: string[] = [];

  sections.push(
    [
      state.ticket ? `**${state.ticket}**` : "",
      `For ${input.requester.displayName}`,
      `\`${input.repo.tlaKey}/${input.repo.name}\``,
      `task \`${input.taskId}\``,
    ]
      .filter(Boolean)
      .join(" · "),
  );

  sections.push("### What changed", summaryOfTurn(state, 1) || "_No summary provided._");

  // Decisions are the turn's own; an earlier turn's are in its thread.
  const decisions = state.turn === 1 ? (state.author?.decisions ?? []) : [];
  if (decisions.length > 0) {
    sections.push("### Decisions", decisions.map(renderDecision).join("\n"));
  }

  const questions = state.author?.questions ?? [];
  const leftovers = leftoverFindings(state);
  if (questions.length > 0 || leftovers.length > 0) {
    const lines = [
      ...questions.map(renderQuestionLine),
      ...leftovers.map(
        (finding) =>
          `- 🔍 **${finding.id}** \`${finding.severity}\` ${finding.title}${where(finding)} — ${outcomeOf(finding)}`,
      ),
    ];
    sections.push(
      "### Needs your input",
      `${lines.join("\n")}\n\nReply in the threads, then tell the task to read them.`,
    );
  }

  sections.push("### Approval", renderApproval(assessApproval(state)));
  sections.push("### Checks", renderChecks(state));

  if (state.followUps.length > 0) {
    sections.push(
      "### Updates",
      state.followUps
        .map((entry) => {
          const title =
            state.history.find((turn) => turn.turn === entry.turn)?.title ??
            (entry.turn === state.turn ? state.author?.title : undefined);
          return `- Turn ${entry.turn}${title ? `: ${title}` : ""}`;
        })
        .join("\n") + "\n\nThe request and the answer of each update are in a thread below.",
    );
  }

  const review: string[] = [describeOutcome(state), ""];
  if (state.author?.testing.trim()) {
    review.push(`**Testing (author's account):** ${state.author.testing.trim()}`, "");
  }
  for (const round of state.rounds) review.push(...renderRound(round, state.findings));
  if (state.escalation) {
    const lines = state.escalation.decisions.map((decision) => {
      const finding = state.findings.find((candidate) => candidate.id === decision.findingId);
      const verb =
        decision.decision === "fix"
          ? "fix it (sided with the reviewer)"
          : "accept as is (sided with the author)";
      return `- **${decision.findingId}** ${finding?.title ?? ""}: ${verb}${decision.note ? ` — ${decision.note}` : ""}`;
    });
    review.push("**Requester decisions**", "", lines.join("\n") || "_None recorded._", "");
    if (state.escalation.instructions) {
      review.push(`Instructions given:\n${quote(state.escalation.instructions)}`, "");
    }
  }
  if (leftovers.length > 0) {
    review.push(
      "**Open points for the human reviewer**",
      "",
      leftovers.flatMap(renderFinding).join("\n"),
    );
  }
  const blocking = state.rounds.filter((round) => !round.advisory).length;
  sections.push(details(`Adversarial review: ${blocking} round(s)`, review.join("\n")));
  sections.push(details("Original request", quote(input.prompt)));

  if (input.skippedPaths.length > 0) {
    sections.push(
      "### Not included",
      `These paths changed in the workspace but could not be published through the API (submodule entries): ${input.skippedPaths.map((path) => `\`${path}\``).join(", ")}`,
    );
  }

  sections.push(
    "---",
    "_Opened by an agent. A human reviews and merges; the agents do not approve their own work._",
  );
  return sections.join("\n\n");
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

/** A follow-up from the requester, posted when its turn starts. */
export function renderRequestNote(input: { requester: User; text: string; turn: number }): string {
  return markNote(
    [
      `💬 **${input.requester.displayName}** asked for an update (turn ${input.turn}):`,
      quote(input.text),
      "_Working on it. The answer comes as a reply here._",
    ].join("\n\n"),
  );
}

/**
 * The answer to a turn that added a commit, or answered without one: a reply in
 * the request's thread, or a comment of its own when there is none.
 */
export function renderTurnComment(input: {
  taskId: string;
  prompt: string;
  requester: User;
  state: PipelineState;
  /** Null when the turn changed no files. */
  commitSha: string | null;
  baseBranch: string;
  /** True when the request is quoted in the thread this answers. */
  inThread?: boolean;
}): string {
  const { state } = input;
  const sections = [
    input.commitSha
      ? `✅ **Updated** for ${input.requester.displayName} in ${input.commitSha.slice(0, 12)}`
      : `💬 **Answered** for ${input.requester.displayName}, without changing files`,
  ];
  if (!input.inThread) {
    const message =
      state.turn === 1
        ? input.prompt
        : state.followUps.find((entry) => entry.turn === state.turn)?.text;
    if (message) sections.push(quote(message));
  }
  sections.push(state.author?.summary.trim() || "_No summary provided._");
  const decisions = state.author?.decisions ?? [];
  if (decisions.length > 0) {
    sections.push(`**Decisions**\n\n${decisions.map(renderDecision).join("\n")}`);
  }
  const continuation = state.continuation;
  if (input.commitSha && continuation?.mergedBase) {
    sections.push(
      continuation.conflicts.length > 0
        ? `Merged \`${input.baseBranch}\` in and resolved conflicts in ${continuation.conflicts.map((file) => `\`${file}\``).join(", ")}.`
        : `Merged \`${input.baseBranch}\` in; there were no conflicts.`,
    );
  }
  if (input.commitSha && state.checks.length > 0) {
    sections.push(
      state.checks
        .map((check) => `${checkIcon(check)} \`${check.command}\`: ${checkResult(check)}`)
        .join("\n"),
    );
  }
  if (input.commitSha) {
    const approval = assessApproval(state, { thisTurn: true });
    const agent = approval.agent
      ? ` Reviewer agent: ${approval.agent.recommendation === "auto_approve" ? "auto-approve" : "human review"}, risk ${approval.agent.risk}.`
      : "";
    sections.push(
      `${describeTurnReview(state)}${agent} Task \`${input.taskId}\`, turn ${state.turn}.`,
    );
  }
  return markNote(sections.join("\n\n"));
}

/** A decision left to the requester, as a thread on the line it concerns. */
export function renderQuestionNote(question: Question): string {
  const options =
    question.options.length > 0
      ? `\n\n${question.options.map((option, index) => `${index + 1}. ${option.trim()}`).join("\n")}`
      : "";
  return markNote(
    [
      `❓ **Decision for you:** ${question.question.trim()}${options}`,
      question.assumed.trim() ? `For now the change does this: ${question.assumed.trim()}` : "",
      "_Reply here, then tell the task to read the comments._",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** A review finding the agents left open, as a thread on its line. */
export function renderFindingNote(finding: Finding): string {
  return markNote(
    [
      `🔍 **${finding.id}** \`${finding.severity}\` ${finding.title} — ${outcomeOf(finding)}`,
      finding.detail.trim(),
      finding.suggestion?.trim() ? `Suggestion: ${finding.suggestion.trim()}` : "",
      finding.authorResponse
        ? `Author (${finding.authorResponse.action}): ${finding.authorResponse.note.trim()}`
        : "",
      "_Reply here if it should be fixed, then tell the task to read the comments._",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** The author's answer to a comment on the pull request. */
export function renderThreadReply(reply: string, done: boolean): string {
  return markNote(`${done ? "✅" : "💬"} ${reply.trim()}`);
}

import type { Repo, User } from "../domain";
import type { Finding, ReviewRound } from "../review/protocol";
import type { PipelineState } from "./state";

function where(finding: Finding): string {
  return finding.file ? ` (\`${finding.file}${finding.line ? `:${finding.line}` : ""}\`)` : "";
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
  const lines = [`<details><summary>${title}</summary>`, "", round.summary.trim(), ""];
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
  lines.push("</details>");
  return lines;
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

/**
 * The comment left on a pull request each time a turn adds a commit to it. The
 * description is only rewritten on pull requests the factory opened; the comment
 * is what tells a human following the pull request that it moved, and why.
 */
export function renderTurnComment(input: {
  taskId: string;
  requester: User;
  state: PipelineState;
  commitSha: string;
  baseBranch: string;
}): string {
  const { state } = input;
  const message =
    state.followUps.find((entry) => entry.turn === state.turn)?.text ?? "(the original request)";
  const sections = [
    `**Updated by Agent Factory** for ${input.requester.displayName} (commit ${input.commitSha.slice(0, 12)})`,
    quote(message),
    state.author?.summary.trim() || "_No summary provided._",
  ];
  const continuation = state.continuation;
  if (continuation?.mergedBase) {
    sections.push(
      continuation.conflicts.length > 0
        ? `Merged \`${input.baseBranch}\` in and resolved conflicts in ${continuation.conflicts.map((file) => `\`${file}\``).join(", ")}.`
        : `Merged \`${input.baseBranch}\` in; there were no conflicts.`,
    );
  }
  if (state.checks.length > 0) {
    sections.push(
      state.checks.map((check) => `- \`${check.command}\`: ${checkResult(check)}`).join("\n"),
    );
  }
  sections.push(`${describeTurnReview(state)} Task \`${input.taskId}\`, turn ${state.turn}.`);
  return sections.join("\n\n");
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

  sections.push("## Summary", summaryOfTurn(state, 1) || "_No summary provided._");
  if (state.followUps.length > 0) {
    sections.push(
      "## Follow-ups",
      state.followUps
        .map((entry) =>
          [
            `**Turn ${entry.turn}**, the requester asked:`,
            quote(entry.text),
            summaryOfTurn(state, entry.turn) || "_No summary recorded._",
          ].join("\n\n"),
        )
        .join("\n\n"),
    );
  }
  if (state.author?.testing.trim())
    sections.push(`**Testing (author's account):** ${state.author.testing.trim()}`);

  sections.push(
    "## Task",
    quote(input.prompt),
    `Requested by ${input.requester.displayName} through Agent Factory · \`${input.repo.tlaKey}/${input.repo.name}\` · task \`${input.taskId}\``,
  );

  sections.push("## Verification");
  if (state.checks.length === 0) {
    sections.push(
      "_No lint or test commands were configured or detected, so none were run by the pipeline._",
    );
  } else {
    sections.push(
      [
        "| Check | Result |",
        "| --- | --- |",
        ...state.checks.map((check) => `| \`${check.command}\` | ${checkResult(check)} |`),
      ].join("\n"),
    );
  }

  sections.push("## Adversarial review", describeOutcome(state));
  for (const round of state.rounds) sections.push(renderRound(round, state.findings).join("\n"));

  if (state.escalation) {
    const lines = state.escalation.decisions.map((decision) => {
      const finding = state.findings.find((candidate) => candidate.id === decision.findingId);
      const verb =
        decision.decision === "fix"
          ? "fix it (sided with the reviewer)"
          : "accept as is (sided with the author)";
      return `- **${decision.findingId}** ${finding?.title ?? ""}: ${verb}${decision.note ? ` — ${decision.note}` : ""}`;
    });
    sections.push("## Requester decisions", lines.join("\n") || "_None recorded._");
    if (state.escalation.instructions) {
      sections.push(`Instructions given:\n${quote(state.escalation.instructions)}`);
    }
  }

  const leftovers = state.findings.filter(
    (finding) =>
      finding.status === "open" ||
      finding.status === "fix_ordered" ||
      finding.status === "accepted_by_user",
  );
  if (leftovers.length > 0) {
    sections.push(
      "## Open points for the human reviewer",
      leftovers.flatMap(renderFinding).join("\n"),
    );
  }

  if (input.skippedPaths.length > 0) {
    sections.push(
      "## Not included",
      `These paths changed in the workspace but could not be published through the API (submodule entries): ${input.skippedPaths.map((path) => `\`${path}\``).join(", ")}`,
    );
  }

  sections.push(
    "---",
    "Opened by Agent Factory. A human reviews and merges; the agents do not approve their own work.",
  );
  return sections.join("\n\n");
}

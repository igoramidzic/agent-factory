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

  sections.push("## Summary", state.author?.summary.trim() || "_No summary provided._");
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
        ...state.checks.map((check) => {
          const result = check.passed
            ? "passed"
            : check.failedOnBase
              ? "fails (also fails on the base branch)"
              : check.timedOut
                ? "**timed out**"
                : `**fails** (exit ${check.exitCode})`;
          return `| \`${check.command}\` | ${result} |`;
        }),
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

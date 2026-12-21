import type { Finding } from "./protocol";

export interface CheckReport {
  command: string;
  exitCode: number;
  passed: boolean;
  failedOnBase: boolean;
  timedOut: boolean;
  outputTail: string;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

export function formatFinding(finding: Finding): string {
  const where = finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ""})` : "";
  const parts = [
    `${finding.id} [${finding.severity}] ${finding.title}${where}`,
    indent(finding.detail),
  ];
  if (finding.suggestion) parts.push(indent(`Suggested fix: ${finding.suggestion}`));
  if (finding.authorResponse) {
    parts.push(
      indent(`Author answered (${finding.authorResponse.action}): ${finding.authorResponse.note}`),
    );
  }
  if (finding.reviewerRuling?.status === "still_open") {
    parts.push(indent(`Reviewer kept it open: ${finding.reviewerRuling.note}`));
  }
  if (finding.userDecision) {
    const decision =
      finding.userDecision.decision === "fix"
        ? "REQUESTER DECISION (binding): fix this."
        : "Requester decision: accepted as is.";
    if (finding.decisionPrompt) parts.push(indent(finding.decisionPrompt.question));
    const answer =
      finding.userDecision.note || finding.decisionPrompt?.[finding.userDecision.decision];
    parts.push(indent(`${decision}${answer ? ` ${answer}` : ""}`));
  }
  return parts.join("\n");
}

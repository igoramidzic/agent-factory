import { isOwnNote } from "../pipeline/pr-body";
import type { ReviewThread, ThreadNote } from "../ports/scm";

// Match the entire clean template. A positive correctness verdict alone says
// nothing about security or tests, and extra text may contain a request.
const cleanReview = [
  "Code Review",
  "No critical correctness issues found. Code is logically sound.",
  "Security Review",
  "No security vulnerabilities or secret leaks detected.",
  "Conformance to Tests",
  "Test coverage and standards are fully compliant.",
]
  .join(" ")
  .toLowerCase();

function reviewStatus(body: string): "ordinary" | "report" | "resolved" | "clear" {
  // Strip only the trailing support block. Its question isn't a review request.
  const text = body
    .replace(/[*_`]/g, "")
    .trim()
    .replace(
      /\n(?:---\s*)?ID:\s*[\da-f-]+\s+Need help or have feedback\? Contact (?:\[[^\s\]]+\]\(mailto:)?[^\s@]+@[^\s@]+$/i,
      "",
    )
    .trim();
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#\p{Extended_Pictographic}\uFE0F+-]+/u, "").trim())
    .filter(Boolean);
  const heading = lines[0];
  const reReview = /^re-review summary$/i.test(heading ?? "");
  const codeReview = /^code review$/i.test(heading ?? "");
  if (codeReview && lines.join(" ").replace(/\s+/g, " ").toLowerCase() === cleanReview)
    return "resolved";
  if (reReview || codeReview) lines.shift();
  const content = lines.join(" ").replace(/\s+/g, " ");
  const request =
    /\[(?!resolved\])|\b(?:actionable fix|please|must fix|changes requested|still outstanding)\b|\?/i.test(
      content,
    );
  // Closing individual findings doesn't clear unrelated earlier reports.
  if (!request && lines.length && lines.every((line) => /^\[resolved\](?:\s|$)/i.test(line)))
    return "resolved";
  if (
    reReview &&
    !request &&
    /\ball (?:previous|prior) findings (?:are |have been )?resolved\b/i.test(content) &&
    /\bno new (?:correctness or security )?(?:regressions|issues|findings)\b/i.test(content)
  )
    return "clear";
  return reReview || codeReview ? "report" : "ordinary";
}

/** The last person to speak determines whose turn it is, even on a thread
 * GitLab still marks unresolved. Standalone notes have no resolve button. */
export function pendingFeedback(
  threads: ReviewThread[],
  authors: (string | null | undefined)[],
  lastNoteId: number,
): ThreadNote[] {
  const own = new Set(authors.map((login) => login?.toLowerCase()));
  const pending: ThreadNote[] = [];
  const clearedThrough = new Map<string, number>();
  const reports = new Set<number>();
  for (const thread of threads) {
    if (thread.resolved) continue;
    const note = thread.notes.findLast((entry) => !entry.system);
    if (
      note &&
      note.id > lastNoteId &&
      note.author &&
      !own.has(note.author.toLowerCase()) &&
      note.body.trim() &&
      !isOwnNote(note.body)
    ) {
      if (!thread.resolvable && !thread.position) {
        const status = reviewStatus(note.body);
        if (status === "resolved") continue;
        if (status === "report") reports.add(note.id);
        if (status === "clear") {
          const author = note.author.toLowerCase();
          clearedThrough.set(author, Math.max(clearedThrough.get(author) ?? 0, note.id));
          continue;
        }
      }
      pending.push(note);
    }
  }
  // Match the worker's inbox limit. Process oldest first so the next turn's
  // cursor never skips an older thread when more than 30 are outstanding.
  return pending
    .filter(
      (note) =>
        !reports.has(note.id) || note.id > (clearedThrough.get(note.author.toLowerCase()) ?? 0),
    )
    .sort((a, b) => a.id - b.id)
    .slice(0, 30);
}

import { isOwnNote } from "../pipeline/pr-body";
import type { ReviewThread, ThreadNote } from "../ports/scm";

// A re-review is posted as a new standalone note on each push. Only an
// explicit all-clear supersedes earlier reports from that same reviewer.
function isReReview(body: string): boolean {
  return /^[^\p{L}\p{N}]*re-review summary\b/iu.test(body);
}

function isAllClear(body: string): boolean {
  const text = body.replace(/[*_`]/g, "").replace(/\s+/g, " ");
  return (
    /\ball (?:previous|prior) findings (?:are |have been )?resolved\b/i.test(text) &&
    /\bno new (?:correctness or security )?(?:regressions|issues|findings)\b/i.test(text) &&
    !/\[(?:new|open|unresolved|pending|persistent)\]|\b(?:actionable fix|please|must fix|changes requested|still outstanding)\b|\?/i.test(
      text,
    )
  );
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
      if (!thread.resolvable && !thread.position && isReReview(note.body)) {
        reports.add(note.id);
        if (isAllClear(note.body)) {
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

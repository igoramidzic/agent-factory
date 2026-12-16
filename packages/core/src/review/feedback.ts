import { isOwnNote } from "../pipeline/pr-body";
import type { ReviewThread, ThreadNote } from "../ports/scm";

/** The last person to speak determines whose turn it is, even on a thread
 * GitLab still marks unresolved. Standalone notes have no resolve button. */
export function pendingFeedback(
  threads: ReviewThread[],
  authors: (string | null | undefined)[],
  lastNoteId: number,
): ThreadNote[] {
  const own = new Set(authors.map((login) => login?.toLowerCase()));
  const pending: ThreadNote[] = [];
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
      pending.push(note);
    }
  }
  // Match the worker's inbox limit. Process oldest first so the next turn's
  // cursor never skips an older thread when more than 30 are outstanding.
  return pending.sort((a, b) => a.id - b.id).slice(0, 30);
}

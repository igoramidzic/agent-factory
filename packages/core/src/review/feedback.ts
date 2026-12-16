import { isOwnNote } from "../pipeline/pr-body";
import type { ReviewThread, ThreadNote } from "../ports/scm";

/** The last person to speak determines whose turn it is, even on a thread
 * GitLab still marks unresolved. Standalone notes have no resolve button. */
export function feedbackDecision(
  thread: ReviewThread,
  authors: (string | null | undefined)[],
  lastNoteId: number,
) {
  if (thread.resolved) return "resolved";
  const note = thread.notes.findLast((entry) => !entry.system);
  if (!note) return "system";
  if (note.id <= lastNoteId) return "seen";
  if (!note.author || !note.body.trim()) return "incomplete";
  if (authors.some((login) => login?.toLowerCase() === note.author.toLowerCase())) return "author";
  if (isOwnNote(note.body)) return "factory";
  return note;
}

export function pendingFeedback(
  threads: ReviewThread[],
  authors: (string | null | undefined)[],
  lastNoteId: number,
): ThreadNote[] {
  const pending: ThreadNote[] = [];
  for (const thread of threads) {
    const result = feedbackDecision(thread, authors, lastNoteId);
    if (typeof result !== "string") pending.push(result);
  }
  // Match the worker's inbox limit. Process oldest first so the next turn's
  // cursor never skips an older thread when more than 30 are outstanding.
  return pending.sort((a, b) => a.id - b.id).slice(0, 30);
}

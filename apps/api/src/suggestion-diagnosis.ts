import {
  feedbackDecision,
  type ReviewThread,
  type SuggestionDiagnosis,
  type ThreadNote,
} from "@af/core";
import { ScmError, type GitLabDirectory } from "@af/scm-gitlab";

export interface Probe {
  directory: GitLabDirectory;
  project: string;
  number: number;
  noteId: number | undefined;
  report: SuggestionDiagnosis;
}

// Only match against the existing author search. Never fetch a caller-supplied URL.
export function parseTarget(
  target: string,
  directory: GitLabDirectory,
  report: SuggestionDiagnosis,
): Probe | undefined {
  const prefix = directory.url.replace(/\/+$/, "") + "/";
  const link = /^https?:\/\//i.test(target);
  if (link && !target.startsWith(prefix)) {
    report.reason = "wrong_instance";
    return;
  }
  const path = link ? target.slice(prefix.length) : target;
  const match =
    /^(\w[\w.-]*(?:\/\w[\w.-]*)*?)(?:!|\/-\/merge_requests\/)([1-9]\d*)(?:\/(?:diffs|commits|pipelines)?)?(?:\?[^#]*)?(?:#note_([1-9]\d*))?$/.exec(
      path,
    );
  if (
    !match ||
    !match[1]!.includes("/") ||
    !Number.isSafeInteger(Number(match[2])) ||
    (match[3] && !Number.isSafeInteger(Number(match[3])))
  ) {
    report.reason = "invalid_target";
    return;
  }
  return {
    directory,
    project: match[1]!.toLowerCase(),
    number: Number(match[2]),
    noteId: match[3] ? Number(match[3]) : undefined,
    report,
  };
}

export function gitlabFailure(
  report: SuggestionDiagnosis,
  stage: NonNullable<SuggestionDiagnosis["stage"]>,
  error: unknown,
) {
  report.reason = "gitlab_error";
  report.stage = stage;
  if (error instanceof ScmError && error.status) report.status = error.status;
}

/** For an MR link explain the latest human comment when none are eligible.
 * For a note link explain that exact comment, even if other threads qualify. */
export function explainFeedback(
  probe: Probe,
  threads: ReviewThread[],
  pending: ThreadNote[],
  authors: (string | null | undefined)[],
  lastNoteId: number,
  dismissedThrough: number,
  zeroCount: boolean,
): SuggestionDiagnosis["reason"] {
  const { noteId, report } = probe;
  report.discussions = threads.length;
  report.pending = pending.length;
  if (zeroCount) return "zero_count";
  if (pending.some((note) => !noteId || note.id === noteId)) return "eligible";
  const thread = noteId
    ? threads.find((t) => t.notes.some((note) => note.id === noteId))
    : threads
        .map((t) => ({ thread: t, last: t.notes.findLast((n) => !n.system)?.id ?? 0 }))
        .sort((a, b) => b.last - a.last)[0]?.thread;
  if (!thread) return noteId ? "missing_note" : "no_comments";
  const last = thread.notes.findLast((note) => !note.system);
  if (noteId && thread.notes.some((n) => n.id === noteId && n.system)) return "system";
  if (noteId && last?.id !== noteId) return "superseded";
  const decision = feedbackDecision(thread, authors, lastNoteId);
  if (typeof decision !== "string") return "later_batch";
  if (decision === "seen" && last && last.id <= dismissedThrough) return "dismissed";
  return decision;
}

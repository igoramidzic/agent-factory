import { safePath, sensitive } from "./file-safety";
import type { ReviewDiff } from "./review-contract";

/** One changed file of a pull or merge request, as its host sends it. */
export interface ChangedFile {
  oldPath: string;
  newPath: string;
  status: ReviewDiff["files"][number]["status"];
  /** Its hunks, without the lines that name the file. */
  patch: string;
  /** What the host did not send the hunks for. */
  omitted?: "binary" | "collapsed" | "too large";
}

const LIMITS = { files: 200, lines: 5000, all: 256_000, file: 64_000 };
/** Stands in for a line of code that may hold a credential. */
export const MASKED = "[left out: it may hold a credential]";

const clean = (path: string) => (sensitive.test(path) ? "[protected]" : path);

/** The patch without the lines that may hold a credential. Null when that is not enough. */
function mask(patch: string): string | null {
  // The rest of a key is on lines that look like any other text.
  if (/-----BEGIN [\w ]*PRIVATE KEY-----/.test(patch)) return null;
  const masked = patch
    .split("\n")
    .map((line) => (sensitive.test(line) ? line.slice(0, 1) + MASKED : line))
    .join("\n");
  return sensitive.test(masked) ? null : masked;
}

/**
 * The numbered lines of a change. Only hunks get line numbers, on both sides, so a deletion
 * keeps its old one. People get what a page can show, without the files that may hold a
 * credential. An agent chooses among all files itself, and only the lines of a credential are
 * left out for it.
 */
export function reviewDiff(
  changes: ChangedFile[],
  { partial = false, agent = false }: { partial?: boolean; agent?: boolean } = {},
): ReviewDiff {
  const files: ReviewDiff["files"] = [];
  let budget = agent ? Infinity : LIMITS.all;
  let linesLeft = agent ? Infinity : LIMITS.lines;
  const most = agent ? Infinity : LIMITS.files;
  partial ||= changes.length > most;
  for (const { status, ...file } of changes.slice(0, most)) {
    const oldPath = clean(file.oldPath);
    const newPath = clean(file.newPath);
    const patch = !sensitive.test(file.patch) ? file.patch : agent ? mask(file.patch) : null;
    const omitted =
      patch === null || !safePath(oldPath) || !safePath(newPath)
        ? "protected"
        : file.omitted === "too large" ||
            !linesLeft ||
            patch.length > LIMITS.file ||
            patch.length > budget
          ? "too large"
          : (file.omitted ??
            (/^(Binary files |GIT binary patch)/m.test(patch)
              ? "binary"
              : !patch
                ? "unavailable"
                : null));
    const lines: ReviewDiff["files"][number]["lines"] = [];
    if (patch !== null && !omitted) {
      budget -= patch.length;
      let before = 0;
      let after = 0;
      let inside = false;
      for (const text of patch.split("\n")) {
        if (!linesLeft) {
          partial = true;
          break;
        }
        linesLeft--;
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
        if (hunk) {
          before = Number(hunk[1]);
          after = Number(hunk[2]);
          inside = true;
          lines.push({ old: null, new: null, text });
        } else if (inside && /^[ +-]/.test(text)) {
          lines.push({
            old: text.startsWith("+") ? null : before++,
            new: text.startsWith("-") ? null : after++,
            text,
          });
        }
      }
    }
    if (!lines.length) partial = true;
    files.push({
      oldPath,
      newPath,
      omitted: omitted ?? (lines.length ? null : "unavailable"),
      status,
      lines,
    });
  }
  return { files, partial };
}

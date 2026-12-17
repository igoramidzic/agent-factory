/**
 * A checkpoint's patch, as something a person can look through: one entry per
 * file, with its text diff. Reads what `captureDiff` writes and nothing else.
 */

import type { FileDiff } from "./api-contract";

/** A file with more diff than this is listed without it. */
export const MAX_FILE_DIFF_CHARS = 200_000;
/** Once this much has been included, the remaining files are listed without their diff. */
export const MAX_TOTAL_DIFF_CHARS = 2_000_000;

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** Git quotes a path with special characters as a C string, in UTF-8 bytes. */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (const [, octal, escape, plain] of path
    .slice(1, -1)
    .matchAll(/\\([0-3][0-7]{2})|\\(.)|([^\\]+)/gsu)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else if (escape) bytes.push(...(ESCAPES[escape] ? [ESCAPES[escape]] : encoder.encode(escape)));
    else if (plain) bytes.push(...encoder.encode(plain));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The path in a `---` or `+++` line. Git ends it with a tab when it has a space in it. */
const sidePath = (line: string): string => unquote(line.slice(4).replace(/\t$/, "")).slice(2);

/** The path in a `diff --git` line. Only needed where no other line names it, so both sides match. */
function headerPath(line: string): string {
  const both = line.slice("diff --git ".length);
  return unquote(both.slice(0, (both.length - 1) / 2)).slice(2);
}

function parseFile(lines: string[]): FileDiff {
  let path = "";
  let oldPath: string | null = null;
  let status: FileDiff["status"] = "modified";
  let binary = false;
  let body = lines.length;
  for (const [index, line] of lines.entries()) {
    if (line.startsWith("@@ ")) {
      body = index;
      break;
    }
    if (line.startsWith("new file mode ")) status = "added";
    else if (line.startsWith("deleted file mode ")) status = "deleted";
    else if (line.startsWith("rename from ")) {
      status = "renamed";
      oldPath = unquote(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ")) path = unquote(line.slice("rename to ".length));
    else if (line.startsWith("--- ") && line !== "--- /dev/null") path ||= sidePath(line);
    else if (line.startsWith("+++ ") && line !== "+++ /dev/null") path = sidePath(line);
    else if (line === "GIT binary patch" || line.startsWith("Binary files ")) {
      binary = true;
      break;
    }
  }
  const hunks = lines.slice(body);
  let additions = 0;
  let deletions = 0;
  for (const line of hunks) {
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return {
    path: path || headerPath(lines[0]!),
    oldPath,
    status,
    binary,
    additions,
    deletions,
    diff: hunks.join("\n"),
  };
}

/** Every file in a `git diff`, in git's order. Diffs too long to show are null. */
export function parseChanges(patch: string): FileDiff[] {
  if (!patch.trim()) return [];
  // Inside a diff every line starts with a space, a sign, `@` or a backslash, so
  // this can only be the start of a file. Not `^`: that also matches after a lone \r.
  const files = patch
    .replace(/\n$/, "")
    .split(/(?<=\n)(?=diff --git )/)
    .map((file) => parseFile(file.replace(/\n$/, "").split("\n")));
  let total = 0;
  return files.map((file) => {
    const length = file.diff?.length ?? 0;
    if (length > MAX_FILE_DIFF_CHARS || total + length > MAX_TOTAL_DIFF_CHARS) {
      return { ...file, diff: null };
    }
    total += length;
    return file;
  });
}

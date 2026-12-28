/** A change of files, as a code host sends it. */

import type { ChangedFile } from "@af/core";
import { structuredPatch } from "diff";
import type { Files } from "./bundle";

const range = (start: number, lines: number) => `${lines ? start : start - 1},${lines}`;

/** What differs between two commits, in the order of the paths as Git lists them. */
export function changesOf(before: Files, after: Files): ChangedFile[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .sort()
    .map((path) => {
      const { hunks } = structuredPatch(
        path,
        path,
        before[path] ?? "",
        after[path] ?? "",
        undefined,
        undefined,
        { context: 3 },
      );
      return {
        oldPath: path,
        newPath: path,
        status: !(path in before) ? "added" : !(path in after) ? "removed" : "modified",
        patch: hunks
          .flatMap(({ oldStart, oldLines, newStart, newLines, lines }) => [
            `@@ -${range(oldStart, oldLines)} +${range(newStart, newLines)} @@`,
            ...lines,
          ])
          .join("\n"),
      };
    });
}

/** How many lines a change adds and removes. */
export function linesOf(changes: ChangedFile[]): { added: number; removed: number } {
  const count = (sign: string) =>
    changes.reduce(
      (sum, { patch }) => sum + patch.split("\n").filter((line) => line.startsWith(sign)).length,
      0,
    );
  return { added: count("+"), removed: count("-") };
}

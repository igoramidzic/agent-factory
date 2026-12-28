/**
 * Several files in one text file. The code of a test case has bugs on purpose. As files of their
 * own, linters, test runners and scanners for security would take them for this repository's.
 */

import { parse } from "yaml";

/** What is in each file, by its path. */
export type Files = Record<string, string>;

export interface Bundle {
  /** The YAML before the first file. */
  header: unknown;
  /** New files, and those that are written anew. */
  files: Files;
  /** Lines that others take the place of. The rest of these files stays as it was. */
  edits: Record<string, { old: string; new: string }[]>;
  removed: string[];
}

const MARK = /^-- (?:(file|edit|removed): (\S+)|(old|new)) --$/;

/** Reads the text of a bundle. Its header stands first, and then each file below a line that names it. */
export function parseBundle(text: string): Bundle {
  const sections: { mark: string; path: string; lines: string[] }[] = [
    { mark: "header", path: "", lines: [] },
  ];
  for (const line of text.split("\n")) {
    const mark = MARK.exec(line);
    if (mark) sections.push({ mark: (mark[1] ?? mark[3])!, path: mark[2] ?? "", lines: [] });
    else sections.at(-1)!.lines.push(line);
  }
  const bundle: Bundle = { header: null, files: {}, edits: {}, removed: [] };
  const named = new Set<string>();
  let edited = "";
  for (const { mark, path, lines } of sections) {
    // Blank lines before the next mark are only there to be read more easily.
    const content = lines.join("\n").trimEnd();
    if (path) {
      if (named.has(path)) throw new Error(`${path} is in it twice.`);
      named.add(path);
      edited = mark === "edit" ? path : "";
    }
    if (mark === "header") bundle.header = parse(content) as unknown;
    else if (mark === "file") bundle.files[path] = content + "\n";
    else {
      if (mark === "removed") bundle.removed.push(path);
      if (mark === "edit") bundle.edits[path] = [];
      const edits = bundle.edits[edited];
      if (mark === "old" && content) edits?.push({ old: content, new: "" });
      else if (mark === "new" && edits?.length) edits.at(-1)!.new = content;
      else if (content || mark === "new") throw new Error(`${path || edited}: lines out of place.`);
    }
  }
  return bundle;
}

/** The files after a change. Lines to be replaced have to be there exactly once. */
export function applyBundle(before: Files, { files, edits, removed }: Bundle): Files {
  const after = { ...before, ...files };
  for (const path of removed) {
    if (!(path in before)) throw new Error(`${path} is not there to be removed.`);
    delete after[path];
  }
  for (const [path, list] of Object.entries(edits)) {
    if (!(path in before)) throw new Error(`${path} is not there to be edited.`);
    for (const edit of list) {
      const parts = `\n${after[path]}`.split(`\n${edit.old}\n`);
      if (parts.length !== 2)
        throw new Error(`${path} has these lines ${parts.length - 1} times:\n${edit.old}`);
      after[path] = parts.join(edit.new ? `\n${edit.new}\n` : "\n").slice(1);
    }
  }
  return after;
}

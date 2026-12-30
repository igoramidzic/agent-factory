/**
 * The text files in `cases`: one folder for each codebase, with one file for the code as it is and
 * one for each change to it. A real repository is too large for that. Its commits are in an archive.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { applyBundle, parseBundle, type Bundle, type Files } from "./bundle";
import {
  CASE_GROUPS,
  caseOf,
  parseHeader,
  type CaseHeader,
  type Codebase,
  type ReviewCase,
} from "./cases";
import { ARCHIVE, unpackCommits, type Commits } from "./commits";

const folder = fileURLToPath(new URL("../cases", import.meta.url));

const words = z.string().trim().min(1);
const codebaseHeader = z.strictObject({
  name: words,
  language: words,
  about: words,
  group: z.enum(CASE_GROUPS).optional(),
});

export interface Change {
  name: string;
  header: CaseHeader;
  bundle: Bundle;
}

export interface Source {
  codebase: Codebase;
  files: Files;
  /** For a real repository, the files of each commit that a change was made on. */
  commits?: Commits;
  changes: Change[];
}

/** Says which file an error is about. Whoever writes one makes many. */
function reading<T>(file: string, work: (bundle: Bundle) => T): T {
  try {
    return work(parseBundle(readFileSync(join(folder, file), "utf8")));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`, { cause: error });
  }
}

function sourceOf(id: string): Source {
  const archive = join(folder, id, ARCHIVE);
  return {
    ...(existsSync(archive) && { commits: unpackCommits(readFileSync(archive)) }),
    ...reading(`${id}/codebase.txt`, ({ header, files }) => ({
      codebase: { id, ...codebaseHeader.parse(header) },
      files,
    })),
    changes: readdirSync(join(folder, id))
      .filter((file) => file.endsWith(".txt") && file !== "codebase.txt")
      .sort()
      .map((file) =>
        reading(`${id}/${file}`, (bundle) => ({
          name: file.replace(/\.txt$/, ""),
          header: parseHeader(bundle.header),
          bundle,
        })),
      ),
  };
}

export const readSources = (): Source[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => sourceOf(name))
    .sort((a, b) => (a.codebase.id < b.codebase.id ? -1 : 1));

/** One case for each change. */
export const casesIn = ({ codebase, files, commits, changes }: Source): ReviewCase[] =>
  changes.map(({ name, header, bundle }) => {
    try {
      const before = header.commit ? commits?.[header.commit] : files;
      if (!before) throw new Error(`The archive has no commit ${header.commit}. Pack it again.`);
      return caseOf(codebase, name, { header, before, after: applyBundle(before, bundle) });
    } catch (error) {
      throw new Error(`${codebase.id}/${name}: ${(error as Error).message}`, { cause: error });
    }
  });

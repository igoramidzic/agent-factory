/** Commits of a real repository in one compressed file. Most of their texts are in more than one. */

import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import type { Files } from "./bundle";

export const ARCHIVE = "commits.json.br";

/** The files of each commit, by its full name. */
export type Commits = Record<string, Files>;

interface Packed {
  texts: string[];
  /** For each commit, which text is in each of its files. */
  commits: Record<string, Record<string, number>>;
}

export function packCommits(commits: Commits): Buffer {
  const numbers = new Map<string, number>();
  // One path after the other, so that the versions of a file stand next to each other.
  const paths = [...new Set(Object.values(commits).flatMap((files) => Object.keys(files)))].sort();
  for (const path of paths)
    for (const { [path]: text } of Object.values(commits))
      if (text !== undefined && !numbers.has(text)) numbers.set(text, numbers.size);
  const packed: Packed = {
    texts: [...numbers.keys()],
    commits: Object.fromEntries(
      Object.entries(commits).map(([commit, files]) => [
        commit,
        Object.fromEntries(Object.entries(files).map(([path, text]) => [path, numbers.get(text)!])),
      ]),
    ),
  };
  return brotliCompressSync(JSON.stringify(packed), {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
    },
  });
}

export function unpackCommits(archive: Buffer): Commits {
  const { texts, commits } = JSON.parse(brotliDecompressSync(archive).toString()) as Packed;
  return Object.fromEntries(
    Object.entries(commits).map(([commit, files]) => [
      commit,
      Object.fromEntries(Object.entries(files).map(([path, number]) => [path, texts[number]!])),
    ]),
  );
}

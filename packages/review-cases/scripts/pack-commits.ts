/**
 * Packs the commits that the changes in a folder of `cases` were made on, from a repository on this
 * machine: `pnpm --filter @af/review-cases pack-commits <codebase> [repository]`. Without a repository,
 * it takes this one.
 */

import { execFileSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Files } from "../src/bundle";
import { ARCHIVE, packCommits } from "../src/commits";

const [codebase, repository = "."] = process.argv.slice(2);
if (!codebase) throw new Error("Name the folder in `cases`.");
const folder = fileURLToPath(new URL(`../cases/${codebase}`, import.meta.url));

const git = (args: string[], input?: string) =>
  execFileSync("git", ["-C", repository, ...args], { input, maxBuffer: 2 ** 30 });

/** What this repository once said about how a company runs it. It has no place in a test. */
const COMPANY = { files: "docs/hydrogen/", section: /^## [^\n]*\bHydrogen\n.*?(?=^## )/gms };

/** The text files of a commit. Pictures and links are left out. */
function filesOf(commit: string): Files {
  const files = git(["ls-tree", "-r", "--full-tree", "-z", commit])
    .toString()
    .split("\0")
    .flatMap((entry) => {
      const [, mode, id, path] = /^(\d+) blob (\w+)\t(.+)$/s.exec(entry) ?? [];
      return id && path && mode !== "120000" && !path.startsWith(COMPANY.files)
        ? [{ id, path }]
        : [];
    });
  const output = git(["cat-file", "--batch"], files.map(({ id }) => `${id}\n`).join(""));
  let at = 0;
  return Object.fromEntries(
    files.flatMap(({ path }) => {
      const start = output.indexOf("\n", at) + 1;
      const size = Number(output.toString("utf8", at, start).split(" ")[2]);
      const bytes = output.subarray(start, start + size);
      at = start + size + 1;
      return bytes.includes(0) || !isUtf8(bytes)
        ? []
        : [
            [
              path,
              path === "AGENTS.md"
                ? bytes.toString().replace(COMPANY.section, "")
                : bytes.toString(),
            ],
          ];
    }),
  );
}

const commits = readdirSync(folder)
  .filter((file) => file.endsWith(".txt") && file !== "codebase.txt")
  .flatMap(
    (file) => /^commit: (\w{40})$/m.exec(readFileSync(join(folder, file), "utf8"))?.[1] ?? [],
  );
const archive = packCommits(
  Object.fromEntries([...new Set(commits)].sort().map((commit) => [commit, filesOf(commit)])),
);
writeFileSync(join(folder, ARCHIVE), archive);
process.stdout.write(
  `${new Set(commits).size} commits, ${Math.round(archive.length / 1000)} kB` + "\n",
);

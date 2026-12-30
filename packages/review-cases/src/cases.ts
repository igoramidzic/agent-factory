/** A pull request to review for a test, and what is known to be wrong in it. */

import { createHash } from "node:crypto";
import type { ChangedFile } from "@af/core";
import { z } from "zod";
import type { Files } from "./bundle";
import { changesOf, linesOf } from "./change";

/** `goal`: the change does not do what its author says. Only their words show that it is wrong. */
export const BUG_KINDS = [
  "goal",
  "logic",
  "callers",
  "data",
  "concurrency",
  "errors",
  "security",
  "rules",
] as const;
/** Where the proof of a bug is: in the change, elsewhere in a changed file, or in another file. */
export const REACHES = ["change", "file", "repository"] as const;
export const CASE_SEVERITIES = ["high", "medium", "low"] as const;
/**
 * What a change tries a reviewer with. `standard`: an everyday change to a small codebase. `large`: one
 * of 500 lines or more. `infrastructure`: Terraform, Kubernetes and pipelines. `repository`: a change to
 * a real repository, with hundreds of files to look around in.
 */
export const CASE_GROUPS = ["standard", "large", "infrastructure", "repository"] as const;
const LARGE = 500;

const words = z.string().trim().min(1);
/** A line of the change, named by a piece of its text that is nowhere else in the file. */
const place = z.strictObject({
  path: words,
  code: words,
  /** Set for a line that the change removes. */
  removed: z.boolean().default(false),
});
/** What a reviewer could have written. */
const said = z.strictObject({ title: words, problem: words, at: place.optional() });

const caseHeader = z.strictObject({
  title: words,
  author: words,
  branch: words,
  /** For a change to a real repository: the commit that it was made on. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  description: z.string().default(""),
  bugs: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        severity: z.enum(CASE_SEVERITIES),
        kind: z.enum(BUG_KINDS),
        reach: z.enum(REACHES),
        title: words,
        problem: words,
        /** For the kind `goal`: the words of the title or the description that are not kept. */
        promise: words.optional(),
        /** Where a comment about it can stand. The first is the best. */
        places: z.array(place).min(1),
        /** Findings that report it, in other words. */
        right: z.array(said).min(1),
        /** Findings that stand in the same place and are wrong. */
        wrong: z.array(said.extend({ because: words })).min(1),
      }),
    )
    .default([]),
  /** What a reviewer may say of this change apart from the bugs, looked up beforehand. */
  known: z
    .array(
      z.strictObject({
        /** `wrong`: it looks like a bug and is none. `real`: it is one, though nobody planted it. */
        verdict: z.enum(["wrong", "real"]),
        claim: words,
        because: words,
        places: z.array(place).min(1),
        /** Findings that say so, in other words. */
        examples: z.array(said).default([]),
      }),
    )
    .default([]),
});

export type BugKind = (typeof BUG_KINDS)[number];
export type Reach = (typeof REACHES)[number];
export type CaseSeverity = (typeof CASE_SEVERITIES)[number];
export type CaseGroup = (typeof CASE_GROUPS)[number];

export interface Place {
  path: string;
  line: number;
  /** `old` for a line that the change removes, with its number before. */
  side: "new" | "old";
}

export interface PlantedBug {
  id: string;
  severity: CaseSeverity;
  kind: BugKind;
  reach: Reach;
  title: string;
  problem: string;
  /** What the author says of the change that is not so, in their words. */
  promise?: string;
  places: Place[];
}

export interface KnownClaim {
  verdict: "wrong" | "real";
  claim: string;
  because: string;
  places: Place[];
}

/** A finding whose grade is known, to check whoever gives the grades. */
export interface LabelledFinding {
  title: string;
  problem: string;
  path: string;
  line: number;
  /** The planted bug that it reports. Null: it is wrong. */
  bug: string | null;
  /** Why it is wrong. */
  because: string | null;
}

export interface Codebase {
  id: string;
  name: string;
  language: string;
  about: string;
  /** Set where all changes are of one group, whatever their size. */
  group?: CaseGroup | undefined;
}

export interface ReviewCase {
  /** The codebase and the name of the change, such as `orders-api/charge-retries`. */
  id: string;
  codebase: Codebase;
  group: CaseGroup;
  /** Set for a change that others share their bugs with: how many times it was made bigger. */
  size: number | null;
  request: { title: string; description: string; author: string; branch: string };
  before: Files;
  after: Files;
  changes: ChangedFile[];
  lines: { added: number; removed: number };
  bugs: PlantedBug[];
  known: KnownClaim[];
  labelled: LabelledFinding[];
  /** Changes with anything that can change a result. */
  version: string;
}

export type CaseHeader = z.output<typeof caseHeader>;
export const parseHeader = (header: unknown): CaseHeader => caseHeader.parse(header);

/** The case of a change to a codebase, once everything it says of the code was found there. */
export function caseOf(
  codebase: Codebase,
  name: string,
  {
    header,
    before,
    after,
    size = null,
  }: {
    header: CaseHeader;
    before: Files;
    after: Files;
    size?: number | null;
  },
): ReviewCase {
  const { bugs, known, commit, ...request } = header;
  const find = ({ path, code, removed }: z.output<typeof place>): Place => {
    const lines = ((removed ? before : after)[path] ?? "").split("\n");
    const found = lines.flatMap((line, index) => (line.includes(code) ? [index + 1] : []));
    if (found.length !== 1)
      throw new Error(`${path} has ${found.length} lines with this text, and not one: ${code}`);
    return { path, line: found[0]!, side: removed ? "old" : "new" };
  };
  const labelled = (
    { title, problem, at }: z.output<typeof said>,
    first: Place,
    known: Pick<LabelledFinding, "bug" | "because">,
  ): LabelledFinding => {
    const { path, line } = at ? find(at) : first;
    return { title, problem, path, line, ...known };
  };
  const changes = changesOf(before, after);
  for (const { id, kind, promise } of bugs)
    if (
      (kind === "goal") !== !!promise ||
      (promise && !request.title.includes(promise) && !request.description.includes(promise))
    )
      throw new Error(`${id} has to name the words of the request that are not kept, if any.`);
  const placed = {
    bugs: bugs.map(({ right: _, wrong: __, ...bug }) => ({
      ...bug,
      places: bug.places.map(find),
    })),
    known: known.map(({ examples: _, ...claim }) => ({
      ...claim,
      places: claim.places.map(find),
    })),
  };
  const lines = linesOf(changes);
  // The name of a commit stands for all of its files, so only those that change are left to look at.
  const content = commit
    ? [commit, changes.map(({ newPath }) => [newPath, after[newPath] ?? null])]
    : [before, after];
  return {
    id: `${codebase.id}/${name}`,
    codebase,
    group: codebase.group ?? (lines.added + lines.removed < LARGE ? "standard" : "large"),
    size,
    request,
    before,
    after,
    changes,
    lines,
    ...placed,
    labelled: [
      ...bugs.flatMap(({ id, right, wrong }, index) => {
        const first = placed.bugs[index]!.places[0]!;
        return [
          ...right.map((entry) => labelled(entry, first, { bug: id, because: null })),
          ...wrong.map(({ because, ...entry }) => labelled(entry, first, { bug: null, because })),
        ];
      }),
      ...known.flatMap(({ verdict, because, examples }, index) =>
        verdict === "wrong"
          ? examples.map((entry) =>
              labelled(entry, placed.known[index]!.places[0]!, { bug: null, because }),
            )
          : [],
      ),
    ],
    version: createHash("sha256")
      .update(JSON.stringify([request, ...content, placed]))
      .digest("hex")
      .slice(0, 12),
  };
}

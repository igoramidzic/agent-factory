import { reviewDiff, safePath, sensitive } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  BUG_KINDS,
  CASE_GROUPS,
  CASE_SEVERITIES,
  caseOf,
  parseHeader,
  REACHES,
  reviewCases,
  type Files,
  type Place,
  type ReviewCase,
} from "../src";
import { parseBundle } from "../src/bundle";
import { packCommits, unpackCommits } from "../src/commits";
import { casesIn, type Source } from "../src/sources";

/** Words that would tell a reviewer that this is a test. */
const TEST = /\b(?:planted|canary|benchmark|test case|auto review|reviewers?)\b/i;
/** Those of them that nothing else would say. */
const SURE = /\b(?:canary|af-review-cases)\b/i;
/** Words that would tell where to look, when a change says them. */
const POINTER =
  /\b(?:bugs?|buggy|on purpose|deliberate(?:ly)?|intentional(?:ly)?|wrong(?:ly)?|incorrect(?:ly)?|broken|mistakes?|flaw(?:ed)?)\b/i;

const cases = reviewCases();

/** The files that a rule holds for. In a real repository, only the change itself was written for this. */
const written = (one: ReviewCase, files: Files) =>
  one.group === "repository"
    ? Object.entries(files).filter(([path]) => one.before[path] !== one.after[path])
    : Object.entries(files);

describe.each(cases.map((one) => [one.id, one] as const))("%s", (_id, one) => {
  const diff = reviewDiff(one.changes, { agent: true });
  /** Whether a comment can stand there: a reviewer has to name a line that the change shows. */
  const shown = ({ path, line, side }: Place) =>
    diff.files.some(
      ({ newPath, lines }) => newPath === path && lines.some((entry) => entry[side] === line),
    );

  it("can be read in full", () => {
    expect(one.changes.length).toBeGreaterThan(0);
    expect(diff.partial).toBe(false);
    expect(diff.files.flatMap(({ newPath, omitted }) => (omitted ? [newPath] : []))).toEqual([]);
    for (const files of [one.before, one.after])
      for (const [path, text] of written(one, files)) {
        expect(safePath(path), path).toBe(true);
        // Such a file cannot be opened, or is masked.
        expect(sensitive.exec(text)?.[0], path).toBeUndefined();
      }
  });

  it("does not say that it is a test, or what is wrong", () => {
    const said = Object.values(one.request);
    const added = one.changes.flatMap(({ patch }) =>
      patch.split("\n").filter((line) => line.startsWith("+")),
    );
    for (const text of [...said, ...added]) expect(POINTER.exec(text)?.[0], text).toBeUndefined();
    // The real repository is about reviews itself, so its code may speak of them.
    const code = one.codebase.group === "repository" ? SURE : TEST;
    for (const text of said) expect(TEST.exec(text)?.[0]).toBeUndefined();
    for (const [, text] of written(one, one.after)) expect(code.exec(text)?.[0]).toBeUndefined();
  });

  it("says where each problem shows, in lines of the change", () => {
    for (const { places } of [...one.bugs, ...one.known])
      for (const place of places) expect(place).toSatisfy(shown);
    for (const { path, line } of one.labelled)
      expect(
        shown({ path, line, side: "new" }) || shown({ path, line, side: "old" }),
        `${path}:${line}`,
      ).toBe(true);
  });

  it("has findings with a known grade", () => {
    expect(new Set(one.bugs.map(({ id }) => id)).size).toBe(one.bugs.length);
    for (const { id } of one.bugs)
      expect(one.labelled.filter(({ bug }) => bug === id).length).toBeGreaterThan(0);
    expect(one.labelled.filter(({ bug }) => !bug).length).toBeGreaterThan(0);
  });
});

describe("all cases", () => {
  it("have names of their own", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  });

  it("have a clean change for every two or three with a bug", () => {
    const clean = cases.filter(({ bugs }) => !bugs.length).length;
    expect(clean / cases.length).toBeGreaterThan(0.2);
    expect(clean / cases.length).toBeLessThan(0.5);
  });

  it("cover all kinds of bugs", () => {
    const bugs = cases.flatMap((one) => one.bugs);
    for (const kind of BUG_KINDS) expect(bugs.map((bug) => bug.kind)).toContain(kind);
    for (const reach of REACHES) expect(bugs.map((bug) => bug.reach)).toContain(reach);
    for (const severity of CASE_SEVERITIES)
      expect(bugs.map((bug) => bug.severity)).toContain(severity);
    for (const group of CASE_GROUPS) expect(cases.map((one) => one.group)).toContain(group);
  });
});

describe("the group of a change", () => {
  const of = (lines: number, codebase: object = {}) =>
    caseOf({ id: "shop", name: "Shop", language: "Go", about: "Sells.", ...codebase }, "more", {
      header: parseHeader({ title: "More", author: "sam", branch: "more" }),
      before: { "a.go": "one\n" },
      after: { "a.go": "one\n" + "two\n".repeat(lines) },
    }).group;

  it("goes by its size, unless all changes to the codebase are of one group", () => {
    expect([of(499), of(500)]).toEqual(["standard", "large"]);
    expect(of(500, { group: "infrastructure" })).toBe("infrastructure");
  });
});

describe("a real repository", () => {
  const [first, second] = ["a".repeat(40), "b".repeat(40)];
  const files = { "a.ts": "a();\n", "b.ts": "b();\n" };
  const commits = { [first]: files, [second]: { ...files, "b.ts": "c();\n", "Ü 1.md": "ü\n" } };
  const source = (commit: string): Source => ({
    codebase: { id: "real", name: "Real", language: "Go", about: "Is.", group: "repository" },
    files: {},
    commits: unpackCommits(packCommits(commits)),
    changes: [
      {
        name: "more",
        header: parseHeader({ title: "More", author: "sam", branch: "more", commit }),
        bundle: parseBundle("title: More\n-- edit: b.ts --\n-- old --\nc();\n-- new --\nd();\n"),
      },
    ],
  });

  it("comes out of the archive as it was", () => {
    expect(unpackCommits(packCommits(commits))).toEqual(commits);
  });

  it("is changed as it was at the commit that the change names", () => {
    const [one] = casesIn(source(second));
    expect(one).toMatchObject({ group: "repository", before: commits[second] });
    expect(one!.changes.map(({ newPath }) => newPath)).toEqual(["b.ts"]);
    expect(one!.request).not.toHaveProperty("commit");
    expect(() => casesIn(source(first))).toThrow("b.ts has these lines 0 times");
    expect(() => casesIn(source("c".repeat(40)))).toThrow("Pack it again");
  });

  it("has another version for another commit or another change", () => {
    const [one] = casesIn(source(second));
    const other = source(second);
    other.commits = { ...other.commits, ["d".repeat(40)]: commits[second]! };
    const moved = {
      ...other.changes[0]!,
      header: { ...other.changes[0]!.header, commit: "d".repeat(40) },
    };
    expect(casesIn({ ...other, changes: [moved] })[0]!.version).not.toBe(one!.version);
    const more = parseBundle("title: More\n-- edit: b.ts --\n-- old --\nc();\n-- new --\ne();\n");
    expect(
      casesIn({ ...other, changes: [{ ...other.changes[0]!, bundle: more }] })[0]!.version,
    ).not.toBe(one!.version);
  });
});

describe("a promise that a change does not keep", () => {
  const load = (bug: object) =>
    caseOf({ id: "shop", name: "Shop", language: "TypeScript", about: "Sells." }, "totals", {
      header: parseHeader({
        title: "Round totals",
        author: "sam",
        branch: "totals",
        known: [],
        description: "Totals are whole cents.",
        bugs: [
          {
            id: "fractions",
            severity: "low",
            reach: "change",
            title: "Fractions stay",
            problem: "Nothing is rounded.",
            places: [{ path: "a.ts", code: "sum(" }],
            right: [{ title: "Not rounded", problem: "It is not." }],
            wrong: [{ title: "Too low", problem: "It is.", because: "Nothing is cut off." }],
            ...bug,
          },
        ],
      }),
      before: { "a.ts": "total();\n" },
      after: { "a.ts": "sum(1.5);\n" },
    });

  it("is quoted from the title or the description", () => {
    for (const promise of ["Round totals", "whole cents"])
      expect(load({ kind: "goal", promise }).bugs).toMatchObject([{ promise }]);
    expect(() => load({ kind: "goal", promise: "Whole cents" })).toThrow("fractions has to name");
  });

  it("belongs to every bug of this kind, and to no other", () => {
    expect(() => load({ kind: "goal" })).toThrow("fractions has to name");
    expect(() => load({ kind: "logic", promise: "whole cents" })).toThrow("fractions has to name");
    expect(load({ kind: "logic" }).bugs[0]!.promise).toBeUndefined();
  });
});

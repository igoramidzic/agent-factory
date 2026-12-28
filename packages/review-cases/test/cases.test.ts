import { reviewDiff, safePath, sensitive } from "@af/core";
import { describe, expect, it } from "vitest";
import {
  BUG_KINDS,
  CASE_SEVERITIES,
  caseOf,
  parseHeader,
  REACHES,
  reviewCases,
  type Place,
} from "../src";

/** Words that would tell a reviewer that this is a test. */
const TEST = /\b(?:planted|canary|benchmark|test case|auto review|reviewers?)\b/i;
/** Words that would tell where to look, when a change says them. */
const POINTER =
  /\b(?:bugs?|buggy|on purpose|deliberate(?:ly)?|intentional(?:ly)?|wrong(?:ly)?|incorrect(?:ly)?|broken|mistakes?|flaw(?:ed)?)\b/i;

const cases = reviewCases();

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
      for (const [path, text] of Object.entries(files)) {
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
    for (const text of [...said, ...Object.values(one.after)])
      expect(TEST.exec(text)?.[0]).toBeUndefined();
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

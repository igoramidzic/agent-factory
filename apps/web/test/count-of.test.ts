import { expect, it } from "vitest";
import { countOf } from "../src/lib/format";

it("names an amount with its unit", () => {
  expect(countOf(3, "file")).toBe("3 files");
});

it("adds es after s, x, z, ch and sh", () => {
  expect(countOf(3, "bus")).toBe("3 buses");
  expect(countOf(3, "box")).toBe("3 boxes");
  expect(countOf(3, "waltz")).toBe("3 waltzes");
  expect(countOf(3, "branch")).toBe("3 branches");
  expect(countOf(3, "push")).toBe("3 pushes");
});

it("doubles the z after a single vowel, as in quizzes", () => {
  expect(countOf(3, "quiz")).toBe("3 quizzes");
  expect(countOf(3, "fez")).toBe("3 fezzes");
  expect(countOf(3, "topaz")).toBe("3 topazes");
  expect(countOf(1, "quiz")).toBe("1 quiz");
});

it("keeps the singular for one of a unit that would take es", () => {
  expect(countOf(1, "box")).toBe("1 box");
  expect(countOf(-1, "branch")).toBe("-1 branch");
});

it("uses the singular for one", () => {
  expect(countOf(1, "file")).toBe("1 file");
});

it("uses the singular for minus one", () => {
  expect(countOf(-1, "file")).toBe("-1 file");
});

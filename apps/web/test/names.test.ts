import { expect, it } from "vitest";
import { initialsOf, joinNames } from "../src/lib/names";

it("writes names in one line", () => {
  expect(joinNames(["Ana", "Ben", "Cleo"])).toBe("Ana, Ben, Cleo");
});

it("takes the first letters of a name", () => {
  expect(initialsOf("ana lee")).toBe("AL");
});

it("skips empty parts between spaces", () => {
  expect(initialsOf("Ana  Lee")).toBe("AL");
});

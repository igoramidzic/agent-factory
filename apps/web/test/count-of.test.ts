import { expect, it } from "vitest";
import { countOf } from "../src/lib/format";

it("names an amount with its unit", () => {
  expect(countOf(3, "file")).toBe("3 files");
});

it("uses the singular for one", () => {
  expect(countOf(1, "file")).toBe("1 file");
});

it("uses the singular for minus one", () => {
  expect(countOf(-1, "file")).toBe("-1 file");
});

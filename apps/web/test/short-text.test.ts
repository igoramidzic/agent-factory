import { expect, it } from "vitest";
import { durationText, shortTitle } from "../src/lib/short-text";

it("says how long something took", () => {
  expect(durationText(125)).toBe("2m 5s");
});

it("keeps a title that fits", () => {
  expect(shortTitle("Fix the build")).toBe("Fix the build");
});

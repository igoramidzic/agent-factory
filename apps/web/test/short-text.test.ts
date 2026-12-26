import { expect, it } from "vitest";
import { durationText, shortTitle } from "../src/lib/short-text";

it("says how long something took", () => {
  expect(durationText(125)).toBe("2m 5s");
});

it("leaves out the minutes below one minute", () => {
  expect(durationText(45)).toBe("45s");
  expect(durationText(0)).toBe("0s");
  expect(durationText(59)).toBe("59s");
  expect(durationText(60)).toBe("1m 0s");
});

it("keeps a title that fits", () => {
  expect(shortTitle("Fix the build")).toBe("Fix the build");
});

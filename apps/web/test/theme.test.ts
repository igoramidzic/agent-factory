import { describe, expect, it } from "vitest";
import { isDarkTheme, THEMES } from "../src/lib/theme";

describe("isDarkTheme", () => {
  it("treats dark and midnight as dark", () => {
    expect(isDarkTheme("dark")).toBe(true);
    expect(isDarkTheme("midnight")).toBe(true);
  });

  it("treats light and unknown themes as light", () => {
    expect(isDarkTheme("light")).toBe(false);
    expect(isDarkTheme(undefined)).toBe(false);
    expect(isDarkTheme("system")).toBe(false);
    expect(isDarkTheme("pink")).toBe(false);
  });

  it("offers midnight in the picker", () => {
    expect(THEMES).toContain("midnight");
  });

  it("offers pink in the picker", () => {
    expect(THEMES).toContain("pink");
  });
});

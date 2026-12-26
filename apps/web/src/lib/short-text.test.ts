import { expect, it } from "vitest";
import { shortTitle } from "./short-text";

it("counts the ellipsis within the limit when it cuts a title", () => {
  const cut = shortTitle("a".repeat(80), 60);
  expect(cut).toHaveLength(60);
  expect(cut).toBe("a".repeat(59) + "…");
  expect(shortTitle("abcdef", 5)).toBe("abcd…");
});

it("keeps a title that already fits as it is", () => {
  const exact = "b".repeat(60);
  expect(shortTitle(exact)).toBe(exact);
  expect(shortTitle("short")).toBe("short");
});

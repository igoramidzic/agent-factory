import { expect, it } from "vitest";
import { excerpt } from "../src/excerpt";

it("shows a short message whole, as plain words", () => {
  expect(
    excerpt("## Fix\n\nUse a **trigram** index, see [docs](https://x.dev).", "TRIGRAM"),
  ).toEqual({ before: "Fix Use a ", text: "trigram", after: " index, see docs." });
});

it("cuts a long message between words on both sides", () => {
  const { before, text, after } = excerpt(
    "lorem ".repeat(50) + "needle" + " ipsum".repeat(80),
    "needle",
  );
  expect(before).toMatch(/^…lorem (lorem )*$/);
  expect(text).toBe("needle");
  expect(after).toMatch(/^( ipsum)+…$/);
  expect(before.length + after.length).toBeLessThan(210);
});

it("reads what was typed as text, not as a pattern", () => {
  expect(excerpt("Costs $5 (a+b) in total", "(a+b)").text).toBe("(a+b)");
  expect(excerpt("a-b/c [x] {y}", "b/c [x] {y}")).toEqual({
    before: "a-",
    text: "b/c [x] {y}",
    after: "",
  });
});

it("falls back to the start of the message", () => {
  expect(excerpt("Some words", "absent")).toEqual({ before: "", text: "", after: "Some words" });
});

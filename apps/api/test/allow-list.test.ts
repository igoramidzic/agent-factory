import { describe, expect, it } from "vitest";
import { parseAllowList } from "../src/allow-list";

describe("parseAllowList", () => {
  it("normalizes usernames and email addresses", () => {
    expect(parseAllowList(" @Igor , Listed@Example.TEST,bob")).toEqual(
      new Set(["igor", "listed@example.test", "bob"]),
    );
  });

  it("allows nobody when the list is empty or only separators", () => {
    expect(parseAllowList("").size).toBe(0);
    expect(parseAllowList(" , ,, ").size).toBe(0);
    expect(parseAllowList("@").size).toBe(0);
  });

  it("collapses duplicates that differ only in case or a leading @", () => {
    expect(parseAllowList("igor,@IGOR, Igor ")).toEqual(new Set(["igor"]));
  });

  it("strips only one leading @ and keeps the rest of the entry intact", () => {
    expect(parseAllowList("@@igor,team@corp")).toEqual(new Set(["@igor", "team@corp"]));
  });
});

import { describe, expect, it } from "vitest";
import { tookSuggestion } from "../src/settle";

const lines = (...text: string[]) => text.join("\n") + "\n";
const before = lines("start();", "pay(0);", "end();", "}");

describe("a suggestion", () => {
  const took = (after: string, text = "check();\npay(1);", [from, to] = [2, 2]) =>
    tookSuggestion(before, after, { from: from, to: to, text });

  it("was taken when its lines stand between the same neighbours", () => {
    const taken = lines("start();", "check();", "pay(1);", "end();", "}");
    expect(took(taken)).toBe(true);
    // Something above it changed as well, and the file has other line ends by now.
    expect(took("// New\n" + taken)).toBe(true);
    expect(took(taken.replaceAll("\n", "\r\n"))).toBe(true);
  });

  it("was not taken when the lines are other ones or somewhere else", () => {
    expect(took(before)).toBe(false);
    expect(took(lines("start();", "check();", "end();", "}"))).toBe(false);
    expect(took(before + lines("check();", "pay(1);"))).toBe(false);
  });

  it("can remove lines", () => {
    expect(took(lines("start();", "end();", "}"), "")).toBe(true);
    expect(took(lines("start();", "pay(1);", "end();", "}"), "")).toBe(false);
  });

  it("can be about the first or the last line", () => {
    expect(took("go();\n" + before.split("\n").slice(1).join("\n"), "go();", [1, 1])).toBe(true);
    expect(took(before.replace("}", "} // Done"), "} // Done", [4, 4])).toBe(true);
  });

  it("does not count when the code had the same lines before", () => {
    const twice = before + before;
    expect(tookSuggestion(twice, twice, { from: 2, to: 2, text: "pay(0);" })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { parseKeys } from "../src/controls";

describe("parseKeys", () => {
  it("maps W/S to the left paddle", () => {
    expect(parseKeys("wS", false)).toEqual([
      { type: "move", side: "left", delta: -1 },
      { type: "move", side: "left", delta: 1 },
    ]);
  });

  it("maps arrows to the left paddle with one player and the right with two", () => {
    expect(parseKeys("\x1b[A", false)).toEqual([{ type: "move", side: "left", delta: -1 }]);
    expect(parseKeys("\x1b[B\x1bOA", true)).toEqual([
      { type: "move", side: "right", delta: 1 },
      { type: "move", side: "right", delta: -1 },
    ]);
  });

  it("recognises pause, restart and quit and ignores other keys", () => {
    expect(parseKeys(" pxr q\x03", false).map((a) => a.type)).toEqual([
      "pause",
      "pause",
      "restart",
      "pause",
      "quit",
      "quit",
    ]);
  });
});

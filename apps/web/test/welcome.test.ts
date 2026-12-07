import { describe, expect, it } from "vitest";
import { celebratedName, confettiPieces, showerLength } from "../src/lib/welcome";

describe("celebratedName", () => {
  it("picks out Igor, Scott and Drew by first name, in any case", () => {
    expect(celebratedName("Igor Amidzic")).toBe("Igor");
    expect(celebratedName("  scott ")).toBe("scott");
    expect(celebratedName("DREW Smith")).toBe("DREW");
  });

  it("leaves everyone else alone", () => {
    expect(celebratedName("Igorevich")).toBeNull();
    expect(celebratedName("Great Scott")).toBeNull();
    expect(celebratedName("Andrew")).toBeNull();
    expect(celebratedName("")).toBeNull();
  });
});

describe("confettiPieces", () => {
  it("makes the pieces asked for, inside the viewport, and times the shower", () => {
    const pieces = confettiPieces(10, () => 0.5);
    expect(pieces).toHaveLength(10);
    for (const piece of pieces) {
      expect(piece.left).toBe(50);
      expect(piece.drift).toBe(0);
    }
    expect(showerLength(pieces)).toBeCloseTo(0.75 + 3.5);
    expect(showerLength([])).toBe(0);
  });
});

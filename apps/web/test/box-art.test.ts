import { expect, it } from "vitest";
import { boxGlyph, FEWEST, GRID, MOST, random } from "../src/lib/box-art";

const seeds = Array.from({ length: 500 }, (_, n) => n * 19);

it("draws the same mark for the same seed and many different ones across seeds", () => {
  expect(boxGlyph(427)).toEqual(boxGlyph(427));
  expect(random(9)()).toBe(random(9)());
  const marks = new Set(seeds.map((seed) => JSON.stringify(boxGlyph(seed))));
  expect(marks.size).toBeGreaterThan(seeds.length * 0.95);
});

it("keeps every mark alike: mirrored, about as full, and filled down the middle", () => {
  for (const seed of seeds) {
    const cells = boxGlyph(seed);
    expect(cells).toHaveLength(GRID * GRID);
    const at = (x: number, y: number) => cells.find((c) => c.x === x && c.y === y)!;
    for (const { x, y, filled, order } of cells) {
      expect(filled).toBe(at(GRID - 1 - x, y).filled);
      expect(order >= 0 && order <= 1).toBe(true);
    }
    const count = cells.filter((cell) => cell.filled).length;
    expect(count >= FEWEST && count <= MOST).toBe(true);
    expect(cells.some((cell) => cell.filled && cell.x === (GRID - 1) / 2)).toBe(true);
  }
  // It fills in from the middle out.
  const cells = boxGlyph(1);
  expect(cells.find((c) => c.x === 2 && c.y === 2)!.order).toBe(0);
  expect(cells.find((c) => c.x === 0 && c.y === 0)!.order).toBe(1);
});

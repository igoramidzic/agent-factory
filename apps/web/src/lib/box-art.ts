/**
 * The mark on an empty new chat: a small square of boxes, some filled and some empty, the same
 * on both sides. Every seed fills it differently, with about as many boxes each time, so no two
 * chats look the same while all of them look related. Plain numbers here; the drawing is
 * `components/box-art.tsx`.
 */

/** How many boxes across and down. Odd, so there is a middle column. */
export const GRID = 5;

/** Never fewer or more filled boxes than these, of the 25. */
export const FEWEST = 9;
export const MOST = 15;

/** One box of the mark. */
export interface Cell {
  x: number;
  y: number;
  filled: boolean;
  /** From 0 for the first box to appear to 1 for the last: from the middle outwards. */
  order: number;
}

/** The same numbers for the same seed, in any browser. */
export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh seed for a new chat. */
export function newSeed() {
  return Math.floor(Math.random() * 10000);
}

const HALF = Math.ceil(GRID / 2);
const MIDDLE = (GRID - 1) / 2;

export function boxGlyph(seed: number): Cell[] {
  const next = random(seed);
  // Draw the left half and the middle until the whole mark holds a settled number of boxes.
  const draw = () =>
    Array.from({ length: GRID }, () => Array.from({ length: HALF }, () => next() < 0.5));
  const count = (half: boolean[][]) =>
    half.reduce(
      (sum, row) => sum + row.reduce((n, on, x) => n + (on ? (x === MIDDLE ? 1 : 2) : 0), 0),
      0,
    );
  let left = draw();
  while (count(left) < FEWEST || count(left) > MOST || !left.some((row) => row[MIDDLE]))
    left = draw();
  const farthest = Math.hypot(MIDDLE, MIDDLE);
  const cells: Cell[] = [];
  for (let y = 0; y < GRID; y++)
    for (let x = 0; x < GRID; x++)
      cells.push({
        x,
        y,
        filled: left[y]![Math.min(x, GRID - 1 - x)]!,
        order: Math.hypot(x - MIDDLE, y - MIDDLE) / farthest,
      });
  return cells;
}

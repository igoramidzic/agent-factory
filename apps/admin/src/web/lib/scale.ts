/** Where values stand in a chart, from 0 to 1, and which of them are written beside it. */

import { formatDate, formatNumber, formatShort } from "./format";

export interface Axis {
  place: (value: number) => number;
  ticks: { at: number; label: string }[];
}

/** Round numbers from zero to just above the highest value. */
export function ticksFor(highest: number): number[] {
  if (highest <= 0) return [0, 1];
  const rough = highest / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  // Half a turn does not exist.
  const step = Math.max(1, ([1, 2, 5, 10].find((nice) => nice * power >= rough) ?? 10) * power);
  return Array.from({ length: Math.ceil(highest / step) + 1 }, (_, index) => index * step);
}

const [SECOND, MINUTE, HOUR] = [1000, 60_000, 3_600_000];
/** Round times, in milliseconds. */
const STEPS = [
  [1, [100, 200, 500]],
  [SECOND, [1, 2, 5, 10, 15, 30]],
  [MINUTE, [1, 2, 5, 10, 15, 30]],
  [HOUR, [1, 2, 6, 12, 24]],
].flatMap(([unit, some]) => (some as number[]).map((many) => many * (unit as number)));

/** The same for a time in milliseconds, which is round at 30 seconds and not at 25. */
export function durationTicks(highest: number): number[] {
  if (highest <= 0) return [0, SECOND];
  const step =
    STEPS.find((step) => highest / step <= 4) ?? Math.ceil(highest / 4 / (24 * HOUR)) * 24 * HOUR;
  return Array.from({ length: Math.ceil(highest / step) + 1 }, (_, index) => index * step);
}

/** From zero to a little above the highest, so that no dot sits on the edge. */
export function fromZero(highest: number): Axis {
  const top = Math.max(1, highest) * 1.06;
  const power = 10 ** Math.floor(Math.log10(top / 3));
  const step = [5, 2, 1].find((nice) => nice * power <= top / 3)! * power;
  return {
    place: (value) => value / top,
    ticks: Array.from({ length: Math.floor(top / step) + 1 }, (_, index) => ({
      at: index * step,
      label: formatShort(index * step),
    })),
  };
}

/** Scores up to 100. Where all are high, the axis begins higher, so that they stand apart. */
export function scores(lowest = 0): Axis {
  const from = Math.min(80, Math.max(0, Math.floor(lowest / 20) * 20));
  return {
    place: (value) => (value - from) / (100 - from),
    ticks: [from, (from + 100) / 2, 100].map((at) => ({ at, label: formatNumber(at) })),
  };
}

/**
 * Only as much of the scores from 0 to 100 as is needed, so that those which are close to each other
 * stand apart. It is never less than 20 points, or a small difference would look like a big one.
 */
export function zoomed(ranges: { low: number; high: number }[]): Axis {
  const to = Math.min(100, Math.ceil(Math.max(20, ...ranges.map(({ high }) => high)) / 10) * 10);
  const lowest = Math.min(to, ...ranges.map(({ low }) => low));
  const from = Math.max(0, Math.min(to - 20, Math.floor(lowest / 10) * 10));
  const step = to - from > 50 ? 20 : 10;
  return {
    place: (value) => (value - from) / (to - from),
    ticks: Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, index) => ({
      at: to - index * step,
      label: formatNumber(to - index * step),
    })).reverse(),
  };
}

/** Parts of a hundred, of which none is no accident. */
export const PERCENT: Axis = {
  place: (value) => value / 100,
  ticks: [0, 50, 100].map((at) => ({ at, label: `${at}%` })),
};

/** From the first time to the last. */
export function overTime(times: number[]): Axis {
  const [first, last] = [Math.min(...times), Math.max(...times)];
  return {
    // A little room at both ends, so that no dot sits on the edge.
    place: (at) => (last > first ? 0.04 + (0.92 * (at - first)) / (last - first) : 0.5),
    ticks: [...new Set([first, last])]
      .filter((at, index) => !index || formatDate(at) !== formatDate(first))
      .map((at) => ({ at, label: formatDate(at) })),
  };
}

/** So much of the width does a day take, with some room beside it. */
const DAY = 0.2;
/**
 * One after the other, the oldest first, and equally far apart however much time was between them.
 * So several of one day do not cover each other. A value is the position in `times`. A day is
 * written below its first one, and where there is no room for all days, the latest ones are.
 */
export function inOrder(times: number[]): Axis {
  const last = times.length - 1;
  const place = (index: number) => (last ? 0.06 + (0.88 * index) / last : 0.5);
  const ticks: Axis["ticks"] = [];
  for (const [at, label] of [...times.map((time) => formatDate(time)).entries()].reverse()) {
    if (at && formatDate(times[at - 1]!) === label) continue;
    if (!ticks.length || place(ticks[0]!.at) - place(at) >= DAY) ticks.unshift({ at, label });
  }
  return { place, ticks };
}

const LADDER = [10, 30, 100, 300, 1000, 3000, 10_000, 30_000, 100_000];

/** Each step to the right is so many times more. The biggest change would hide the small ones. */
export function manifold(values: number[]): Axis {
  const [from, to] = [Math.min(...values) / 1.25, Math.max(...values) * 1.25];
  return {
    place: (value) => Math.log(value / from) / Math.log(to / from),
    ticks: LADDER.filter((at) => at >= from && at <= to).map((at) => ({
      at,
      label: formatShort(at),
    })),
  };
}

/** A dot that has a name, in pixels. A line through it goes from `high` to `low`. */
export interface Named {
  x: number;
  y: number;
  high: number;
  low: number;
  /** Of its name. */
  width: number;
}
/** The name stands at this height, before its dot or after it. */
export interface Beside {
  before: boolean;
  y: number;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** From a dot to its name, and from one line of text to the next. */
const GAP = 10;
const LINE = 18;
/** Half of what a dot takes, with the ring around it. */
const DOT = 6;
/** The corners of two boxes may touch. */
const TOUCH = 20;

const common = (one: Box, other: Box) =>
  Math.max(0, Math.min(one.right, other.right) - Math.max(one.left, other.left)) *
  Math.max(0, Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top));

const PLACES = [0, -0.7, 0.7, -1.4, 1.4].flatMap((lines) =>
  [false, true].map((before) => ({ before, lines })),
);

/**
 * Where the names of the dots cover the least of each other and of the lines. Those that still would
 * cover something stay away, the last ones first: a pointer or a key finds them all the same.
 */
export function beside(dots: Named[], width: number, height: number): (Beside | null)[] {
  const boxOf = ({ x, width }: Named, { before, y }: Beside): Box => ({
    ...(before
      ? { left: x - GAP - width, right: x - GAP }
      : { left: x + GAP, right: x + GAP + width }),
    top: y - LINE / 2,
    bottom: y + LINE / 2,
  });
  const plot = { left: 0, right: width, top: -LINE / 2, bottom: height + LINE / 2 };
  const marks = dots.map(({ x, y }) => ({
    left: x - DOT,
    right: x + DOT,
    top: y - DOT,
    bottom: y + DOT,
  }));
  const ranges = dots.map(({ x, high, low }) => ({
    left: x - 1,
    right: x + 1,
    top: high,
    bottom: low,
  }));
  const chosen: (Beside | null)[] = dots.map(({ y }) => ({ before: false, y }));

  const covered = (index: number, place: Beside) => {
    const box = boxOf(dots[index]!, place);
    const names = chosen.flatMap((other, at) =>
      other && at !== index ? [boxOf(dots[at]!, other)] : [],
    );
    const inside = common(box, plot);
    return (
      dots[index]!.width * LINE -
      inside +
      [...marks, ...names].reduce((sum, other) => sum + common(box, other), 0)
    );
  };
  const crossed = (index: number, place: Beside) =>
    ranges.filter((range) => common(boxOf(dots[index]!, place), range)).length;
  const settle = () => {
    // Each looks for the best place among the others, and once more after they have moved.
    for (let round = 0; round < 4; round++)
      for (const [index, dot] of dots.entries()) {
        if (!chosen[index]) continue;
        const places = PLACES.map(({ before, lines }) => {
          const place = { before, y: dot.y + lines * LINE };
          // To cross a line is worse than to move away a little, and to cover a name is worst.
          const cost =
            10 * covered(index, place) + 40 * crossed(index, place) + 10 * Math.abs(lines);
          return { place, cost };
        });
        chosen[index] = places.reduce((best, one) => (one.cost < best.cost ? one : best)).place;
      }
  };

  settle();
  for (;;) {
    const last = chosen.findLastIndex((place, index) => place && covered(index, place) > TOUCH);
    if (last < 0) return chosen;
    chosen[last] = null;
    settle();
  }
}

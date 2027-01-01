/**
 * How sure a number is that comes from test cases. They are a sample of all the cases there could be,
 * and tries of one case resemble each other. So a case counts once, however often it was tried, and
 * what differs from case to case says how far the number could be off.
 */

/** So many of them, such as bugs that were found. */
export interface Share {
  count: number;
  of: number;
}

/** Of 100, with the range in which it would lie on other cases of this kind, 19 times out of 20. */
export interface Score {
  value: number;
  low: number;
  high: number;
}

/** How far one is ahead of another on the cases that both have. */
export interface Lead {
  by: number;
  /** Too little for these cases to tell them apart. */
  tied: boolean;
}

/** One number of two that are compared, on the cases that both have. */
export interface Measured {
  base: number;
  next: number;
  /** So far the two could be apart by chance alone. Null: they share too little to say. */
  chance: number | null;
  /** They are no further apart than that. */
  tied: boolean;
}

/** Cases that two have to share. With fewer, a few lucky ones would look like a result. */
export const ENOUGH = 5;

/** What a case adds to both sides of the fraction. */
export type Part = { won: number; all: number };
/** The same for several cases, by their IDs. */
export type Parts = Map<string, Part>;

/** How far one fraction is above another one, over the cases that both have. */
export interface Gap {
  by: number;
  /** So far apart they can be by chance alone, on as many cases like these. */
  chance: number;
  tied: boolean;
}

export const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

/** The rows with the same key, in the order in which each came first. */
export function grouped<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** Of several lists, the rows whose key is in all of them. */
export function inAll<T>(lists: T[][], key: (row: T) => string): T[][] {
  const keys = lists.map((rows) => new Set(rows.map(key)));
  return lists.map((rows) => rows.filter((row) => keys.every((has) => has.has(key(row)))));
}

/** What each case adds, however often it was tried. */
export function partsBy<T>(rows: T[], caseOf: (row: T) => string, part: (row: T) => Part): Parts {
  return new Map(
    [...grouped(rows, caseOf)].map(([id, tries]) => {
      const parts = tries.map(part);
      const mean = (side: keyof Part) => sum(parts.map((one) => one[side])) / tries.length;
      return [id, { won: mean("won"), all: mean("all") }];
    }),
  );
}

/** The plain fraction. NaN: nothing was there to be won. */
const valueOf = (parts: Part[]) =>
  sum(parts.map(({ won }) => won)) / sum(parts.map(({ all }) => all));

/**
 * The fraction, and what each case does to it. One more case that is half right stands for those that
 * nobody tried: without it, a model that made no mistake yet would seem sure never to make one.
 */
function fraction(parts: Part[]) {
  const usual = sum(parts.map(({ all }) => all)) / parts.length;
  const cases = [...parts, { won: usual / 2, all: usual }];
  const all = sum(cases.map((part) => part.all));
  const value = valueOf(cases);
  return { value, pulls: cases.map((part) => (part.won - value * part.all) / all) };
}

/** Half the width of the range, from what each case does to a value. */
function margin(pulls: number[]): number {
  const free = pulls.length - 1;
  return student(free) * Math.sqrt(((free + 1) / free) * sum(pulls.map((pull) => pull ** 2)));
}

/** The fraction of all of them, of 100, with its range. There has to be one that adds something. */
export function rangeOf(all: Parts): Score {
  const parts = [...all.values()];
  const value = valueOf(parts);
  const { value: middle, pulls } = fraction(parts);
  const off = margin(pulls);
  return {
    value: 100 * value,
    low: 100 * Math.max(0, Math.min(value, middle - off)),
    high: 100 * Math.min(1, Math.max(value, middle + off)),
  };
}

/**
 * Compares two on the cases that both have. Whether a case is hard cancels out, so this tells more
 * than two ranges side by side. Null: there are too few such cases.
 */
export function gapOf(mine: Parts, theirs: Parts): Gap | null {
  const shared = [...mine.keys()].filter((id) => theirs.has(id));
  if (shared.length < ENOUGH) return null;
  const [a, b] = [mine, theirs].map((parts) => shared.map((id) => parts.get(id)!)) as [
    Part[],
    Part[],
  ];
  const by = valueOf(a) - valueOf(b);
  if (Number.isNaN(by)) return null;
  const [first, second] = [fraction(a), fraction(b)];
  const chance = margin(first.pulls.map((pull, index) => pull - second.pulls[index]!));
  return { by, chance, tied: Math.abs(first.value - second.value) <= chance };
}

/** The gap of two fractions, of a hundred. */
export function leadBetween(mine: Parts, theirs: Parts): Lead | null {
  const gap = gapOf(mine, theirs);
  return gap && { by: 100 * gap.by, tied: gap.tied };
}

/** One number of both, in so many, such as bugs found of a hundred. 0 where there was nothing. */
export function measured(per: number, { next, base }: { next: Parts; base: Parts }): Measured {
  const numberOf = (parts: Parts) => {
    const all = sum([...parts.values()].map((part) => part.all));
    return all ? (per * sum([...parts.values()].map(({ won }) => won))) / all : 0;
  };
  const gap = gapOf(next, base);
  return {
    base: numberOf(base),
    next: numberOf(next),
    chance: gap && per * gap.chance,
    tied: !gap || gap.tied,
  };
}

/** Of the trials that two should have, so many need a result. The rest could be the hard ones. */
const NEARLY_ALL = 0.9;

/** Whether nearly all trials on the cases that both have came to a result. */
export function isComplete<T extends { status: string }>(
  sides: [T[], T[]],
  caseOf: (trial: T) => string,
): boolean {
  return inAll(sides, caseOf).every(
    (due) => due.filter(({ status }) => status === "done").length >= NEARLY_ALL * due.length,
  );
}

/** The value that Student's t stays below 39 times out of 40, by its degrees of freedom. */
export function student(free: number): number {
  if (free < 3) return free < 2 ? 12.706 : 4.303;
  const z = 1.959964;
  return (
    z +
    (z ** 3 + z) / (4 * free) +
    (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * free ** 2) +
    (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * free ** 3)
  );
}

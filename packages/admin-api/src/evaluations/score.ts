/**
 * How well a model reviews, from what its trials came to, and how sure that is.
 *
 * The score is the F1 of all planted bugs: missing one and raising a false alarm lower it alike. The
 * cases are a sample of all the changes there could be, and trials of one case resemble each other. So
 * a case counts once, however often it was tried, and what differs from case to case says how far the
 * score could be off.
 */

/** What one review of a test case came to. */
export interface Outcome {
  caseId: string;
  /** How many bugs its change has. */
  planted: number;
  /** How many of them it reports. Saying one twice earns nothing. */
  found: number;
  /** Findings that are wrong. */
  falseAlarms: number;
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

/** Pull requests that two have to share. With fewer, a few lucky reviews would look like a result. */
export const ENOUGH = 5;

/** What a case adds to both sides of the fraction. */
export type Part = { won: number; all: number };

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

/** What each case adds, however often it was tried. */
export function partsBy<T extends { caseId: string }>(
  rows: T[],
  part: (row: T) => Part,
): Map<string, Part> {
  return new Map(
    [...grouped(rows, ({ caseId }) => caseId)].map(([id, tries]) => {
      const parts = tries.map(part);
      const mean = (side: keyof Part) => sum(parts.map((one) => one[side])) / tries.length;
      return [id, { won: mean("won"), all: mean("all") }];
    }),
  );
}

/** The F1 of the bugs: those found count twice, for they are on both of its sides. */
const partsOf = (outcomes: Outcome[]) =>
  partsBy(outcomes, ({ found, planted, falseAlarms }) => ({
    won: 2 * found,
    all: found + planted + falseAlarms,
  }));

/**
 * The fraction, and what each case does to it. One more case that is half right stands for those that
 * nobody tried: without it, a model that made no mistake yet would seem sure never to make one.
 */
function fraction(parts: Part[]) {
  const usual = sum(parts.map(({ all }) => all)) / parts.length;
  const cases = [...parts, { won: usual / 2, all: usual }];
  const all = sum(cases.map((part) => part.all));
  const value = sum(cases.map(({ won }) => won)) / all;
  return { value, pulls: cases.map((part) => (part.won - value * part.all) / all) };
}

/** Half the width of the range, from what each case does to a value. */
function margin(pulls: number[]): number {
  const free = pulls.length - 1;
  return student(free) * Math.sqrt(((free + 1) / free) * sum(pulls.map((pull) => pull ** 2)));
}

/** The fraction of all of them, of 100, with its range. There has to be one that adds something. */
export function rangeOf(parts: Part[]): Score {
  const all = sum(parts.map((part) => part.all));
  const value = sum(parts.map(({ won }) => won)) / all;
  const { value: middle, pulls } = fraction(parts);
  const off = margin(pulls);
  return {
    value: 100 * value,
    low: 100 * Math.max(0, Math.min(value, middle - off)),
    high: 100 * Math.min(1, Math.max(value, middle + off)),
  };
}

/** Null: no bug was planted, so there was none to find. */
export const scoreOf = (outcomes: Outcome[]): Score | null =>
  outcomes.some(({ planted }) => planted) ? rangeOf([...partsOf(outcomes).values()]) : null;

/**
 * Compares two on the cases that both have. Whether a case is hard cancels out, so this tells more
 * than two ranges side by side. Null: there are too few such cases.
 */
export function gapOf(mine: Map<string, Part>, theirs: Map<string, Part>): Gap | null {
  const shared = [...mine.keys()].filter((id) => theirs.has(id));
  if (shared.length < ENOUGH) return null;
  const [a, b] = [mine, theirs].map((parts) => shared.map((id) => parts.get(id)!)) as [
    Part[],
    Part[],
  ];
  const plain = (parts: Part[]) =>
    sum(parts.map(({ won }) => won)) / sum(parts.map(({ all }) => all));
  const by = plain(a) - plain(b);
  if (Number.isNaN(by)) return null;
  const [first, second] = [fraction(a), fraction(b)];
  const chance = margin(first.pulls.map((pull, index) => pull - second.pulls[index]!));
  return { by, chance, tied: Math.abs(first.value - second.value) <= chance };
}

/** How far the score of one is ahead of that of another. */
export function leadOf(one: Outcome[], other: Outcome[]): Lead | null {
  const gap = gapOf(partsOf(one), partsOf(other));
  return gap && { by: 100 * gap.by, tied: gap.tied };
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

/** What all documents that set evaluations side by side have in common. */

import type { Lead } from "@af/admin-api";
import type { Json } from "../api";
import { listOf, points } from "../format";
import {
  times,
  type Decision,
  type ReportCell,
  type ReportSection,
  type ReportTable,
} from "./document";

/** Tells apart those that would be called the same, by the first of `more` that differs in them. */
export function distinct(names: string[], ...more: string[][]): string[] {
  const twice = (all: string[], name: string) => all.filter((one) => one === name).length > 1;
  const told = more.reduce(
    (all, details) =>
      all.map((name, at) => (twice(all, name) && details[at] ? `${name}, ${details[at]}` : name)),
    names,
  );
  return told.map((name, at) =>
    twice(told, name)
      ? `${name} (${told.slice(0, at + 1).filter((one) => one === name).length})`
      : name,
  );
}

/** Where there is nothing to say, or nothing to compare. */
export const quietly = (question: string, answer: string, ...text: string[]): Decision => ({
  question,
  answer,
  tone: "quiet",
  text,
});

const or = new Intl.ListFormat("en-GB", { type: "disjunction" });

type Behind = Json<Lead> | null;
/** Whether chance alone could have put it behind the best one. */
const isClose = ({ by, tied }: NonNullable<Behind>) => tied || by <= 0;

/** The best of several that stand in order, the best first. `behind`: how far it is ahead of each. */
export function bestOf({
  question,
  labels,
  behind,
  unit,
  numbers,
  toFindOut,
}: {
  question: string;
  labels: string[];
  behind: Behind[];
  /** What the points are of. */
  unit: string;
  /** What to say of one of them. */
  numbers: (at: number) => string;
  toFindOut: string;
}): Decision {
  const others = labels.map((_, at) => at).slice(1);
  const close = others.filter((at) => behind[at] && isClose(behind[at]));
  const beaten = others.filter((at) => behind[at] && !isClose(behind[at]));
  const first = [0, ...close];
  const ahead = beaten.length
    ? [
        `${labels[0]} is ahead of ${listOf(beaten.map((at) => `${labels[at]} by ${points(behind[at]!.by)}`))}, ${unit}.`,
      ]
    : [];
  const said = first.map((at) => `${labels[at]} ${numbers(at)}.`);
  if (!beaten.length)
    return {
      question,
      answer: "Too close to tell",
      text: ["Chance alone could make the differences between them.", ...said, toFindOut],
    };
  return {
    question,
    answer: or.format(first.map((at) => labels[at]!)),
    text: [
      ...(close.length ? ["These are too close to tell apart."] : []),
      ...said,
      ...ahead,
      ...(close.length ? [toFindOut] : []),
    ],
  };
}

/** How far each is behind the best one, as a cell of a table. */
export const behindCell = (behind: Behind, at: number): ReportCell =>
  !at ? "Best" : !behind ? "–" : isClose(behind) ? "Can be chance" : `${points(behind.by)} behind`;

const SAME = 1e-9;
export const isSame = (one: number, other: number) => Math.abs(one - other) < SAME;

/** How much better or worse the next one is, as a cell of a table, where that is more than chance. */
export function differenceCell(
  { base, next, tied }: { base: number; next: number; tied: boolean },
  {
    higherIsBetter,
    say,
  }: { higherIsBetter: boolean; say: (by: number, isMore: boolean) => string },
): ReportCell {
  if (isSame(base, next)) return "The same";
  if (tied) return "Can be chance";
  return {
    text: say(Math.abs(next - base), next > base),
    tone: next > base === higherIsBetter ? "good" : "bad",
  };
}

/** All numbers in one table. `unfair`: they came out like this, and do not say `who is better`. */
export const sideBySideSection = (
  table: ReportTable,
  { unfair, asked }: { unfair: boolean; asked: "who is better" | "which one is best" },
): ReportSection => ({
  title: "Side by side",
  parts: [
    ...(unfair
      ? [
          {
            text: `These numbers are what came out. For the reason above, they do not say ${asked}.`,
          },
        ]
      : []),
    { table },
  ],
});

/** What would tell two apart that are too close. `both`: how often each test was tried in both. */
export const threeTries = (test: string, both: number) =>
  `To find out, run both with three tries for each ${test}. Here ${both === 1 ? "one try is all that both have" : "there were two"}.`;

/** What was tried, such as a pull request that was reviewed. */
interface Tried {
  test: string;
  was: string;
}
const AVERAGE = "Several tries of one count as their average.";

/** Why two evaluations can differ by chance. `chances`: how much they can, in words. */
export const chanceInTwo = (
  { test, was }: Tried,
  { base, next, chances }: { base: number; next: number; chances: string[] },
): string[] => [
  `Each ${test} was ${was} ${
    base === next
      ? `${times(next)} in both`
      : `${times(base)} in one and ${times(next)} in the other`
  }. ${AVERAGE}`,
  `The two are compared on each ${test} by itself, so it does not matter which of them are hard.`,
  ...(chances.length ? [`Differences of up to ${listOf(chances)} can be chance.`] : []),
];

/** Why several can. `tries`: how often each of them tried it, and `who` that was. */
export const chanceInMore = (
  { test, was }: Tried,
  tries: { many: number; who: string }[],
): string[] => [
  new Set(tries.map(({ many }) => many)).size === 1
    ? `Each ${test} was ${was} ${times(tries[0]!.many)} in all of them.`
    : `Each ${test} was ${was} ${listOf(tries.map(({ many, who }) => `${times(many)} ${who}`))}.`,
  AVERAGE,
  `The best one is compared with each of the others on every ${test} by itself, so it does not matter which of these are hard.`,
  "Where it says that something can be chance, the same evaluations could come out the other way round.",
];

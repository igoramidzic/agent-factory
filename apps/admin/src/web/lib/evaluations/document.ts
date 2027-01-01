/** What a document about evaluations is made of. The page and the file that somebody downloads are
 * made of the same one, so that they never say different things. */

import type { Lead, Share } from "@af/admin-api";
import type { Json } from "../api";
import { formatDate, formatNumber, listOf, points } from "../format";
import type { Tone } from "../words";

/** All texts can have names in backticks, as in Markdown. */
export type ReportCell =
  | string
  | {
      text: string;
      tone?: Tone;
      /** From 0 to 1, for a bar beside it. */
      share?: number;
    };
export interface ReportTable {
  columns: { label: string; number?: boolean }[];
  rows: ReportCell[][];
}
/** One number that stands by itself, with its name above it. */
export interface Figure {
  label: string;
  value: string;
  /** What the number is made of. */
  hint?: string;
  /** From 0 to 1, for a bar below it. */
  share?: number;
}
export type ReportPart =
  { text: string } | { list: string[] } | { table: ReportTable } | { figures: Figure[] };
export interface ReportSection {
  title: string;
  /** What it comes down to, for whoever does not open it. It is only on the page. */
  brief?: string | undefined;
  parts: ReportPart[];
  /** Where somebody can do something about it. It is only on the page. */
  link?: { label: string; to: string };
}
export interface Decision {
  question: string;
  answer: string;
  /** Only for what is good or bad in itself. */
  tone?: Tone;
  text: string[];
}
export interface ReportDocument {
  title: string;
  about: string;
  decisions: Decision[];
  /** The rest of the first page. */
  summary: ReportSection[];
  /** What the first page is made of, by the question that it answers. */
  details: { title: string; sections: ReportSection[] }[];
}

export const textOf = (...sentences: (string | false | null | undefined)[]): ReportPart => ({
  text: sentences.filter(Boolean).join(" "),
});

export const dayOf = (at: string) => formatDate(at, { year: "numeric" });
const TIMES = ["no times", "once", "twice", "three times", "four times", "five times"];
export const times = (tries: number) => TIMES[tries] ?? `${tries} times`;

export const percent = (value: number, digits = 0) => `${Number(value.toFixed(digits))}%`;

export const shareOf = ({ count, of }: Share) =>
  of ? `${percent((100 * count) / of)} (${formatNumber(count)} of ${formatNumber(of)})` : "–";
export const barOf = (share: Share, text = shareOf(share)): ReportCell =>
  share.of ? { text, share: share.count / share.of } : text;
/** The same share as a number by itself. `what` it is a share of, where the name does not say so. */
export const figureOf = (label: string, { count, of }: Share, what = ""): Figure => ({
  label,
  value: percent((100 * count) / of),
  hint: `${formatNumber(count)} of ${formatNumber(of)}${what && ` ${what}`}`,
  share: count / of,
});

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

/** `chats-gemini-4-30-dec-2026` */
export const slugOf = (...parts: string[]) =>
  parts
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

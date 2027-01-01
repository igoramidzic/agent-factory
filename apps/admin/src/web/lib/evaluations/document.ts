/** What a document about evaluations is made of. The page and the file that somebody downloads are
 * made of the same one, so that they never say different things. */

import type { Share } from "@af/admin-api";
import { formatDate, formatNumber } from "../format";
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

/** `chats-gemini-4-30-dec-2026` */
export const slugOf = (...parts: string[]) =>
  parts
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

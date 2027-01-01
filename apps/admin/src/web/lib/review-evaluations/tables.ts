/** The names, tables and sections that all documents about auto review share. */

import type {
  Contender,
  InstructionsFor,
  Measure,
  ModelResult,
  Reported,
  Share,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import {
  barOf,
  dayOf,
  percent,
  shareOf,
  slugOf,
  textOf,
  type ReportSection,
  type ReportTable,
} from "../evaluations/document";
import { capital, count, formatDuration, formatNumber, formatShort, listOf } from "../format";
import { calledAlone, titleOf } from "./names";
import { handledBy, handledIn, linesIn, timedIn } from "./results";
import type { NameOf } from "./versions";
import { BUG_GROUPS, CASE_GROUPS } from "./words";

export type Result = Json<ModelResult>;

const code = (name: string) => `\`${name}\``;

const inTen = (value: number, digits = 0) => String(Number(value.toFixed(digits + 1)));
/** What every table and every target calls it. */
export const MEASURES: Record<
  Measure,
  { label: string; format: (value: number, digits?: number) => string; most: string }
> = {
  bugs: { label: "Bugs found", format: percent, most: "At least" },
  falseAlarms: { label: "False alarms in 10 reviews", format: inTen, most: "At most" },
  failed: {
    label: "Reviews that failed",
    format: (value, digits = 0) => percent(value, digits + 1),
    most: "At most",
  },
  tokens: {
    label: "Tokens for a review",
    format: (value) => formatShort(Math.round(value)),
    most: "At most",
  },
};

/** What its reviewer was told, called by the day on which that was new. */
export const versionOf = (
  { instructions: { reviewer } }: Pick<Json<Reported>, "instructions">,
  nameOf: NameOf,
) =>
  reviewer.length
    ? `instructions of ${listOf(reviewer.map(nameOf))}`
    : "instructions that are not known";
/** With its ID, which stays the same wherever somebody reads this. */
export const exactly = (version: string, nameOf: NameOf) => {
  const name = nameOf(version);
  return name === version ? code(version) : `${name} ${code(version)}`;
};

export const failedOf = ({ unfinished, reviews }: Pick<Result, "unfinished" | "reviews">) =>
  reviews ? MEASURES.failed.format((100 * unfinished) / reviews) : "–";

/** The same bugs in ever larger changes: how far each of these goes on finding them. */
export function sizesTable(rows: { label: string; result: Result }[]): ReportTable {
  const foundIn = ({ bugs, lines }: Result["sizes"][number]) =>
    barOf(bugs, `${shareOf(bugs)} in ${count(lines, "line")}`);
  return {
    columns: [
      { label: "" },
      { label: "It can handle" },
      { label: "Found in the smallest", number: true },
      { label: "In the largest", number: true },
    ],
    rows: rows.map(({ label, result }) => [
      label,
      result.handles ? handledIn(result.handles) : handledBy(result),
      foundIn(result.sizes[0]!),
      result.sizes.length > 1 ? foundIn(result.sizes.at(-1)!) : "–",
    ]),
  };
}

const TIMES_TITLE = "How long a review takes";
const lasted = (seconds: number) => formatDuration(1000 * seconds);
/**
 * How long reviews took, by the size of the change. A report that was saved before these times were in
 * it has no such section.
 */
export function timesSection(all: { label: string; result: Result }[]): ReportSection[] {
  const sizes = timedIn(all.map(({ result }) => result));
  if (!sizes.length) return [];
  const timed = (result: Result, from: number) => result.times?.find((one) => one.from === from);
  const text = textOf(
    "Bigger changes take longer, so these times are apart by how many lines were changed.",
    "The time of the judge is not in them.",
  );
  if (all.length > 1)
    return [
      {
        title: TIMES_TITLE,
        parts: [
          text,
          {
            table: {
              columns: [
                { label: "Half of the reviews are done within" },
                ...all.map(({ label }) => ({ label, number: true })),
              ],
              rows: sizes.map((size) => [
                capital(linesIn(size)),
                ...all.map(({ result }) => {
                  const mine = timed(result, size.from);
                  return mine ? lasted(mine.median) : "–";
                }),
              ]),
            },
          },
        ],
      },
    ];
  const { times = [] } = all[0]!.result;
  const [first, last] = [times[0]!, times.at(-1)!];
  return [
    {
      title: TIMES_TITLE,
      brief: listOf(
        [...new Set([first, last])].map((one) => `${lasted(one.median)} (${linesIn(one)})`),
      ),
      parts: [
        text,
        {
          table: {
            columns: [
              { label: "Changed lines" },
              { label: "Reviews", number: true },
              { label: "Half are done within", number: true },
              { label: "9 of 10 are done within", number: true },
              { label: "The longest", number: true },
            ],
            rows: times.map((one) => [
              capital(linesIn(one)),
              formatNumber(one.reviews),
              lasted(one.median),
              one.most === null ? "Too few to say" : lasted(one.most),
              lasted(one.longest),
            ]),
          },
        },
      ],
    },
  ];
}

/** Of each type of bug, how many each of these found. */
export function bugsTable(all: { label: string; result: Result }[]): ReportTable {
  const sharesIn = (result: Result, group: "severity" | "reach" | "kind"): Record<string, Share> =>
    result[group];
  return {
    columns: [
      { label: "" },
      { label: "Type" },
      ...all.map(({ label }) => ({ label, number: true })),
    ],
    rows: (["severity", "reach", "kind"] as const).flatMap((group) => {
      const { title, names } = BUG_GROUPS[group];
      return Object.entries<string>(names)
        .filter(([name]) => all.some(({ result }) => sharesIn(result, group)[name]!.of))
        .map(([name, label], index) => [
          index ? "" : title,
          label,
          ...all.map(({ result }) => barOf(sharesIn(result, group)[name]!)),
        ]);
    }),
  };
}

/** How each evaluation was set up, one beside the other. */
export function settingsTable(
  columns: { label: string; evaluation: Json<Reported> }[],
  nameOf: NameOf,
): ReportTable {
  const row = (label: string, say: (one: Json<Reported>) => string) => [
    label,
    ...columns.map(({ evaluation }) => say(evaluation)),
  ];
  const told = (whom: InstructionsFor) => (one: Json<Reported>) =>
    one.instructions[whom].map((version) => exactly(version, nameOf)).join(", ") || "–";
  return {
    columns: [{ label: "" }, ...columns.map(({ label }) => ({ label }))],
    rows: [
      row("Evaluation", titleOf),
      row("Reviewer", calledAlone),
      row("Instructions of the reviewer", told("reviewer")),
      row("Judge", ({ judge }) => (judge ? modelName(judge) : "–")),
      row("Instructions of the judge", told("judge")),
      row("Pull requests", ({ cases }) => formatNumber(cases)),
      row("Tries for each", ({ repeats }) => formatNumber(repeats)),
      row("Tokens used", ({ used }) => formatShort(used)),
      row("Started", ({ createdAt }) => dayOf(createdAt)),
      row("Last result", ({ lastAt }) => (lastAt ? dayOf(lastAt) : "–")),
    ],
  };
}

/** Where it finds the fewest bugs, if that differs at all. */
function weakest(shares: { label: string; share: Share }[]): string | undefined {
  const [least, ...others] = shares
    .filter(({ share }) => share.of)
    .toSorted((a, b) => a.share.count / a.share.of - b.share.count / b.share.of);
  if (!least || !others.length) return undefined;
  const { count, of } = least.share;
  return `Weakest: ${least.label.toLowerCase()}, ${percent((100 * count) / of)} found`;
}

export const weakestGroup = ({ groups }: Result) =>
  weakest(groups.map(({ group, bugs }) => ({ label: CASE_GROUPS[group].label, share: bugs })));
export const weakestKind = ({ kind }: Result) =>
  weakest(
    Object.entries<string>(BUG_GROUPS.kind.names).map(([name, label]) => ({
      label,
      share: (kind as Record<string, Share>)[name]!,
    })),
  );

/** `auto-review-gemini-4-low-30-dec-2026` */
export const fileOf = (...parts: string[]) => slugOf("auto review", ...parts);

/** What a contender and what it was told are called in a file name. */
export const partsOf = (one: Json<Reported>, nameOf: NameOf) => [
  calledAlone(one satisfies Contender),
  ...one.instructions.reviewer.map(nameOf),
];

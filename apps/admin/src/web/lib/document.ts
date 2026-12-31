/**
 * What a document about evaluations is made of. The page and the file that somebody downloads are
 * made of the same one, so that they never say different things.
 */

import type {
  Contender,
  InstructionsFor,
  Lead,
  Measure,
  ModelResult,
  Reported,
  Share,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "./api";
import {
  calledAlone,
  handledBy,
  handledIn,
  linesIn,
  listOf,
  timedIn,
  titleOf,
} from "./evaluations";
import { count, formatDate, formatDuration, formatNumber, formatShort } from "./format";
import type { NameOf } from "./instructions";
import { BUG_GROUPS, CASE_GROUPS, type Tone } from "./words";

type Result = Json<ModelResult>;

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
const code = (name: string) => `\`${name}\``;
export const dayOf = (at: string) => formatDate(at, { year: "numeric" });
const TIMES = ["no times", "once", "twice", "three times", "four times", "five times"];
export const times = (tries: number) => TIMES[tries] ?? `${tries} times`;

export const percent = (value: number, digits = 0) => `${Number(value.toFixed(digits))}%`;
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

export const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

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
const points = (by: number) => (by < 0.5 ? "less than a point" : count(Math.round(by), "point"));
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

/** A name that somebody typed must not turn into a tag, or end a cell. */
const plainly = (text: string) => text.replaceAll("<", "&lt;").replaceAll("\n", " ");
const cellText = (cell: ReportCell) =>
  plainly(typeof cell === "string" ? cell : cell.text).replaceAll("|", "\\|");

/** In a file, which has no tiles, each figure is a line of a table. */
export const figuresTable = (figures: Figure[]): ReportTable => ({
  columns: [{ label: "" }, { label: "Result", number: true }],
  rows: figures.map(({ label, value, hint }) => [label, hint ? `${value} (${hint})` : value]),
});

function markdownPart(part: ReportPart): string {
  if ("figures" in part) return markdownPart({ table: figuresTable(part.figures) });
  if ("text" in part) return plainly(part.text);
  if ("list" in part) return part.list.map((line) => `- ${plainly(line)}`).join("\n");
  const { columns, rows } = part.table;
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(columns.map(({ label }) => label || " ")),
    line(columns.map(({ number }) => (number ? "---:" : "---"))),
    ...rows.map((cells) => line(cells.map((cell) => cellText(cell) || " "))),
  ].join("\n");
}

/** The whole report as a file that wikis, chats and code hosts show well. */
export function markdownOf({ title, about, decisions, summary, details }: ReportDocument): string {
  const section = ({ title, parts }: ReportSection, level: string) =>
    [`${level} ${plainly(title)}`, ...parts.map(markdownPart)].join("\n\n");
  return (
    [
      `# ${plainly(title)}`,
      plainly(about),
      ...decisions.map(({ question, answer, text }) =>
        [`## ${question}`, `**${plainly(answer)}.** ${plainly(text.join(" "))}`].join("\n\n"),
      ),
      ...summary.map((one) => section(one, "##")),
      ...details.flatMap(({ title, sections }) => [
        `## ${title}`,
        ...sections.map((one) => section(one, "###")),
      ]),
    ].join("\n\n") + "\n"
  );
}

/** `chats-gemini-4-30-dec-2026` */
export const slugOf = (...parts: string[]) =>
  parts
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
/** `auto-review-gemini-4-low-30-dec-2026` */
export const fileOf = (...parts: string[]) => slugOf("auto review", ...parts);

/** What a contender and what it was told are called in a file name. */
export const partsOf = (one: Json<Reported>, nameOf: NameOf) => [
  calledAlone(one satisfies Contender),
  ...one.instructions.reviewer.map(nameOf),
];

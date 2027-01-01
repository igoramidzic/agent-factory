/** Two evaluations of auto review head to head, in words. */

import type {
  Check,
  Compared,
  DescribedBug,
  InstructionChange,
  InstructionsFor,
  Measure,
  ModelResult,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import {
  barOf,
  percent,
  textOf,
  times,
  type Decision,
  type ReportCell,
  type ReportDocument,
  type ReportPart,
  type ReportTable,
} from "../evaluations/document";
import { capital, count, formatDuration, formatNumber, listOf } from "../format";
import { SEVERITY_WORDS } from "../review-words";
import { calledAlone, namesOf, titleOf } from "./names";
import { tokensOf } from "./results";
import {
  bugsTable,
  exactly,
  fileOf,
  MEASURES,
  partsOf,
  settingsTable,
  sizesTable,
  timesSection,
  versionOf,
  weakestGroup,
  weakestKind,
} from "./tables";
import type { NameOf } from "./versions";
import { CASE_GROUPS, INSTRUCTION_KINDS } from "./words";

type Data = Json<Compared>;
type Result = Json<ModelResult>;
/** What the two are called: after what is not the same in them. */
type Labels = Record<"base" | "next", string>;

function labelsOf({ about, base, next }: Data, nameOf: NameOf): Labels {
  if (about === "nothing") return { base: "The older one", next: "The newer one" };
  const model = namesOf([base, next]);
  const say = (one: Data["next"]) =>
    ({
      model: model(one),
      instructions: capital(versionOf(one, nameOf)),
      both: `${model(one)}, ${versionOf(one, nameOf)}`,
    })[about];
  return { base: say(base), next: say(next) };
}

/** The same name within a sentence. Those of models stay as they are. */
const within = (label: string) =>
  label.replace(/^(Instructions|The)\b/, (word) => word.toLowerCase());

const SAME = 1e-9;
/** Two numbers that are not the same must not look as if they were. */
function valuesOf({ measure, base, next, target }: Check) {
  const { format, most } = MEASURES[measure];
  const values = [base, next, target].filter((value) => value !== null);
  const alike = values.some((a) =>
    values.some((b) => Math.abs(a - b) > SAME && format(a) === format(b)),
  );
  const said = (value: number | null) => (value === null ? "–" : format(value, alike ? 1 : 0));
  return {
    base: said(base),
    next: said(next),
    target: said(target),
    aim: target === null ? "–" : `${most} ${said(target)}`,
  };
}

const points = (by: number) => (by < 0.5 ? "less than a point" : count(Math.round(by), "point"));

/** What `next` does better or worse, where that is more than chance. */
function differenceIn({ measure, base, next, tied }: Check): ReportCell {
  if (Math.abs(next - base) < SAME) return "The same";
  if (tied) return "Can be chance";
  const by = Math.abs(next - base);
  const more = next > base ? "more" : "fewer";
  const said: Record<Measure, () => string> = {
    bugs: () => `${points(by)} ${more}`,
    falseAlarms: () => `${MEASURES.falseAlarms.format(by)} ${more}`,
    failed: () => `${points(by)} ${more}`,
    tokens: () => (base ? `${percent((100 * by) / base)} ${more}` : more),
  };
  return { text: said[measure](), tone: next > base === (measure === "bugs") ? "good" : "bad" };
}

/** Which targets it misses, each in a sentence. */
function shortOf({ checks, release }: Data, state: "missed" | "close"): string[] {
  const said: Record<Measure, (values: ReturnType<typeof valuesOf>) => string> = {
    bugs: ({ next, base }) => `They find fewer bugs: ${next}, and the old ones ${base}.`,
    falseAlarms: ({ next, base }) =>
      `They raise more false alarms: ${next} in 10 reviews, and the old ones ${base}.`,
    failed: ({ next, target }) =>
      `More reviews fail than should: ${next}, and the target is ${target}.`,
    tokens: ({ next, base, target }) =>
      `They use more tokens: ${next} for a review, and the old ones ${base}. The target is ${target}.`,
  };
  const never = release!.lost.filter(({ sure }) => sure === (state === "missed"));
  const bugs = count(never.length, "serious bug");
  return [
    ...(never.length
      ? [
          state === "missed"
            ? `They never found ${bugs} that the old ones find every time.`
            : `They missed ${bugs} that the old ones found.`,
        ]
      : []),
    ...checks
      .filter((check) => check.state === state)
      .map((check) => said[check.measure](valuesOf(check))),
  ];
}

const UNKNOWN: Record<NonNullable<Data["unknown"]>, string> = {
  running: "Not all reviews of the two are there yet.",
  mixed:
    "The instructions changed while one of the two ran, so its reviews are not all alike. Run it again.",
  judge:
    "These two had a different judge, or gave it different instructions. For a fair comparison, use the same judge in both.",
  sizes: "All that both have reviewed are ever larger changes, which give no score.",
  gaps: "Too many reviews have no result, for reasons that say nothing about auto review. Let these run again first.",
  few: "The two have too few pull requests in common. It takes at least five.",
};

const REPLACE = "Can the new instructions replace the old ones?";
const BETTER = "Which one reviews better?";
/** So much less is worth a word. */
const WORTH = 0.1;

/** What would tell two apart that are too close. */
const moreTries = ({ base, next }: Data) => {
  const tries = Math.min(base.repeats, next.repeats);
  return tries < 3
    ? `To find out, run both with three tries for each pull request. Here ${tries === 1 ? "one try is all that both have" : "there were two"}.`
    : "To find out, run both with more tries or more pull requests.";
};

function replaceIn(data: Data): Decision {
  const { verdict } = data.release!;
  if (verdict === "ready") {
    const [bugs, falseAlarms] = data.checks.map(valuesOf);
    return {
      question: REPLACE,
      answer: "Yes",
      tone: "good",
      text: [
        "They reach every target.",
        ...(data.results?.next.bugs.of
          ? [`They find ${bugs!.next} of the bugs, and the old ones ${bugs!.base}.`]
          : []),
        `They raise ${falseAlarms!.next} false alarms in 10 reviews, and the old ones ${falseAlarms!.base}.`,
      ],
    };
  }
  if (verdict === "not_ready")
    return { question: REPLACE, answer: "No", tone: "bad", text: shortOf(data, "missed") };
  return {
    question: REPLACE,
    answer: "Too close to tell",
    tone: "warn",
    text: [...shortOf(data, "close"), "This can be chance.", moreTries(data)],
  };
}

function betterIn(data: Data, labels: Labels): Decision {
  const { about, lead, checks } = data;
  const question = BETTER;
  if (about === "nothing")
    return {
      question,
      answer: "They are the same",
      tone: "quiet",
      text: [
        "Both have the same model and the same instructions. What differs between them shows how much chance does.",
      ],
    };
  const [bugs, falseAlarms, , tokens] = checks;
  /** The one with fewer tokens, if that is more than chance. */
  const frugal = tokens && !tokens.tied && (tokens.next < tokens.base ? "next" : "base");
  const [low, high] = [tokens?.next ?? 0, tokens?.base ?? 0].toSorted((a, b) => a - b);
  const saved = frugal ? 1 - low! / high! : 0;
  const cheaper =
    frugal && saved >= WORTH
      ? [`${labels[frugal]} uses ${percent(100 * saved)} fewer tokens.`]
      : [];
  const why =
    about === "both"
      ? [
          "The model and the instructions both differ, so this cannot say which of them made the difference.",
        ]
      : [];
  if (!lead)
    return {
      question,
      answer: "Cannot be said",
      tone: "quiet",
      text: [
        "None of the pull requests that both have reviewed has a planted bug, so there is no score.",
      ],
    };
  if (lead.tied)
    return {
      question,
      answer: "Too close to tell",
      text: [
        "Nothing tells them apart in how well they review.",
        ...cheaper,
        moreTries(data),
        ...why,
      ],
    };
  const [won, lost] = lead.by > 0 ? (["next", "base"] as const) : (["base", "next"] as const);
  const [found, alarms] = [valuesOf(bugs!), valuesOf(falseAlarms!)];
  return {
    question,
    answer: labels[won],
    text: [
      `It is ${points(Math.abs(lead.by))} ahead, in a score from 0 to 100.`,
      `It finds ${found[won]} of the bugs, and the other one ${found[lost]}. It raises ${alarms[won]} false alarms in 10 reviews, and the other one ${alarms[lost]}.`,
      ...cheaper,
      ...why,
    ],
  };
}

/** What sets the two apart, and what of them counts here. */
function differIn({ about, base, next, cases, changes }: Data, labels: Labels): Decision {
  const changed = changes.reviewer?.length;
  const leftOut = (["base", "next"] as const).flatMap((one) => {
    const left = cases[one] - cases.shared;
    return left
      ? [`${formatNumber(left)} that were only reviewed with ${within(labels[one])}`]
      : [];
  });
  return {
    question: "What is not the same in them?",
    answer: {
      model: "The model",
      instructions: "The instructions",
      both: "The model and the instructions",
      nothing: "Nothing",
    }[about],
    text: [
      ...(about === "nothing" ? [] : [`${labels.base} and ${within(labels.next)}.`]),
      ...(changed ? [`${count(changed, "part")} of the instructions changed.`] : []),
      ...(base.judge !== next.judge
        ? [
            `The judges differ, too: ${listOf([base, next].map(({ judge }) => (judge ? modelName(judge) : "none")))}.`,
          ]
        : []),
      `Both have reviewed ${count(cases.shared, "pull request")} that were the same. Only these count here.`,
      ...(leftOut.length ? [`Left out: ${listOf(leftOut)}.`] : []),
    ],
  };
}

/** Both next to each other, and how far they are apart or what the new one has to reach. */
function sideBySide(data: Data, labels: Labels): ReportTable {
  const { checks, results, lead, release, unknown } = data;
  const { base, next } = results!;
  const score = (result: Result) => (result.score ? String(Math.round(result.score.value)) : "–");
  const RESULTS = {
    met: { text: "Reached", tone: "good" },
    close: { text: "Too close to tell", tone: "warn" },
    missed: { text: "Missed", tone: "bad" },
  } as const;
  /** What follows the two numbers. */
  const last = (said: ReportCell, check?: Check): ReportCell[] =>
    release
      ? [check ? valuesOf(check).aim : "–", check?.state ? RESULTS[check.state] : "No target"]
      : unknown
        ? []
        : [said];
  const leading: ReportCell = !lead
    ? "–"
    : Math.abs(lead.by) < SAME
      ? "The same"
      : lead.tied
        ? "Can be chance"
        : {
            text: `${points(Math.abs(lead.by))} ${lead.by > 0 ? "more" : "fewer"}`,
            tone: lead.by > 0 ? "good" : "bad",
          };
  return {
    columns: [
      { label: "" },
      { label: labels.base, number: true },
      { label: labels.next, number: true },
      ...(release
        ? [{ label: "Target", number: true }, { label: "Result" }]
        : unknown
          ? []
          : [{ label: "Difference" }]),
    ],
    rows: [
      ...(base.score && next.score ? [["Score", score(base), score(next), ...last(leading)]] : []),
      ...checks
        .filter(({ measure }) => measure !== "bugs" || next.bugs.of)
        .map((check) => {
          const said = valuesOf(check);
          return [
            MEASURES[check.measure].label,
            said.base,
            said.next,
            ...last(differenceIn(check), check),
          ];
        }),
      [
        "Time for a review",
        formatDuration(1000 * base.seconds),
        formatDuration(1000 * next.seconds),
        ...(release ? ["–", "No target"] : unknown ? [] : ["–"]),
      ],
    ],
  };
}

function groupsTable({ base, next }: NonNullable<Data["results"]>, labels: Labels): ReportTable {
  return {
    columns: [
      { label: "Kind" },
      { label: "Pull requests", number: true },
      ...(["base", "next"] as const).map((one) => ({
        label: `Bugs found: ${labels[one]}`,
        number: true,
      })),
      ...(["base", "next"] as const).map((one) => ({
        label: `False alarms in 10: ${labels[one]}`,
        number: true,
      })),
      { label: "Tokens for a review", number: true },
    ],
    rows: next.groups.map((now) => {
      const was = base.groups.find(({ group }) => group === now.group);
      const alarms = (one: typeof was) =>
        one ? MEASURES.falseAlarms.format(10 * one.falseAlarms) : "–";
      return [
        CASE_GROUPS[now.group].label,
        formatNumber(now.cases),
        was ? barOf(was.bugs) : "–",
        barOf(now.bugs),
        alarms(was),
        alarms(now),
        [was, now].map((one) => (one ? MEASURES.tokens.format(tokensOf(one)) : "–")).join(" and "),
      ];
    }),
  };
}

const GRAVITY = ["high", "medium", "low"];
/** The gravest ones are on the first page. */
const NAMED = 5;
function onlyTable({ base, next }: Data["only"], labels: Labels, most = Infinity): ReportTable {
  const rows = [
    ...base.map((one) => [one, labels.base] as const),
    ...next.map((one) => [one, labels.next] as const),
  ].toSorted(([a], [b]) => GRAVITY.indexOf(a.bug.severity) - GRAVITY.indexOf(b.bug.severity));
  return {
    columns: [
      { label: "Severity" },
      { label: "Bug" },
      { label: "Pull request" },
      { label: "Only found by" },
    ],
    rows: rows
      .slice(0, most)
      .map(([{ bug, title }, by]: readonly [Json<DescribedBug>, string]) => [
        SEVERITY_WORDS[bug.severity].label,
        bug.title.replace(/\.$/, ""),
        title,
        by,
      ]),
  };
}

const LISTED: Record<InstructionChange["change"], string> = {
  added: "New",
  removed: "Gone",
  changed: "Changed",
};
export const changeLine = ({ change, kind, name, lines: { added, removed } }: InstructionChange) =>
  kind === "limit"
    ? `${LISTED[change]}: how much the model gets.`
    : `${LISTED[change]}: ${INSTRUCTION_KINDS[kind].toLowerCase()} “${name}”${
        change === "changed"
          ? `, ${count(added, "line")} added and ${formatNumber(removed)} removed`
          : ""
      }.`;

const changesIn = ({ changes, base, next }: Data, nameOf: NameOf): ReportPart[] =>
  (["reviewer", "judge"] as const).flatMap((whom: InstructionsFor): ReportPart[] => {
    const all = changes[whom];
    const [was, now] = [base, next].map(({ instructions }) => instructions[whom].at(-1));
    if (was === now) return [{ text: `The ${whom} was told the same in both.` }];
    const [from, to] = [was, now].map((version) =>
      version ? `those of ${exactly(version, nameOf)}` : "some that are not known",
    );
    const text = `The instructions of the ${whom} differ, from ${from} to ${to}.`;
    return all
      ? [{ text }, { list: all.map(changeLine) }]
      : [
          textOf(
            text,
            "The text of one of them was not kept, so this cannot say what is different.",
          ),
        ];
  });

function chanceIn({ checks, base, next }: Data): ReportPart[] {
  const said: Record<Exclude<Measure, "failed">, (chance: string) => string> = {
    bugs: (chance) => `${chance.replace("%", "")} points in the bugs found`,
    falseAlarms: (chance) => `${chance} false alarms in 10 reviews`,
    tokens: (chance) => `${chance} tokens for a review`,
  };
  const chances = checks.flatMap(({ measure, chance }) => {
    if (chance === null || measure === "failed") return [];
    const value = MEASURES[measure].format(chance, chance < 1 ? 1 : 0);
    // Where nothing varied, there is nothing to warn of.
    return parseFloat(value) ? [said[measure](value)] : [];
  });
  return [
    {
      list: [
        `Each pull request was reviewed ${
          base.repeats === next.repeats
            ? `${times(next.repeats)} in both`
            : `${times(base.repeats)} in one and ${times(next.repeats)} in the other`
        }. Several tries of one count as their average.`,
        "The two are compared on each pull request by itself, so it does not matter which of them are hard.",
        ...(chances.length ? [`Differences of up to ${listOf(chances)} can be chance.`] : []),
      ],
    },
  ];
}

/** What two evaluations say side by side, from the answer down to the settings. */
export function comparisonOf(data: Data, nameOf: NameOf): ReportDocument {
  const { about, unknown, base, next, cases, results, only, found, changes, release } = data;
  const labels = labelsOf(data, nameOf);
  const apart = only.base.length + only.next.length;
  const changed = Object.values(changes).reduce((sum, list) => sum + (list?.length ?? 0), 0);
  const [first, second] = [
    { label: labels.base, result: results?.base },
    { label: labels.next, result: results?.next },
  ];
  const grown = [first, second].flatMap(({ label, result }) =>
    result?.sizes.length ? [{ label, result }] : [],
  );
  return {
    title:
      about === "nothing"
        ? `${calledAlone(next)}, twice the same`
        : `${labels.next} beside ${within(labels.base)}`,
    about: `Evaluation “${titleOf(next)}” beside “${titleOf(base)}”, on the ${count(cases.shared, "pull request")} that both have reviewed.`,
    decisions: [
      unknown
        ? {
            question: about === "instructions" ? REPLACE : BETTER,
            answer: "Cannot be said",
            tone: "quiet",
            text: [UNKNOWN[unknown]],
          }
        : release
          ? replaceIn(data)
          : betterIn(data, labels),
      differIn(data, labels),
    ],
    summary: [
      ...(results && cases.shared
        ? [
            {
              title: "Side by side",
              parts: [
                ...(unknown
                  ? [
                      textOf(
                        "These numbers are what came out. For the reason above, they do not say who is better.",
                      ),
                    ]
                  : []),
                { table: sideBySide(data, labels) },
              ],
            },
          ]
        : []),
      ...(results?.next.bugs.of
        ? [
            {
              title: "Bugs that only one of them found",
              parts: [
                textOf(
                  `At least once, both found ${count(found.both, "bug")}, and neither found ${formatNumber(found.neither)}.`,
                  apart
                    ? `${labels.base} alone found ${formatNumber(only.base.length)}, and ${within(labels.next)} alone ${formatNumber(only.next.length)}.`
                    : "There is none that only one of them found.",
                  apart > NAMED && "These are the gravest.",
                ),
                ...(apart ? [{ table: onlyTable(only, labels, NAMED) }] : []),
              ],
            },
          ]
        : []),
    ],
    details: [
      ...(results
        ? [
            {
              title: "More results",
              sections: [
                ...(cases.shared
                  ? [
                      {
                        title: "By kind of pull request",
                        brief: weakestGroup(results.next),
                        parts: [{ table: groupsTable(results, labels) }],
                      },
                    ]
                  : []),
                ...(results.next.bugs.of
                  ? [
                      {
                        title: "By type of bug",
                        brief: weakestKind(results.next),
                        parts: [
                          {
                            table: bugsTable([
                              { label: labels.base, result: results.base },
                              { label: labels.next, result: results.next },
                            ]),
                          },
                        ],
                      },
                    ]
                  : []),
                ...(apart > NAMED
                  ? [
                      {
                        title: "All bugs that only one of them found",
                        brief: count(apart, "bug"),
                        parts: [{ table: onlyTable(only, labels) }],
                      },
                    ]
                  : []),
                ...timesSection([
                  { label: labels.base, result: results.base },
                  { label: labels.next, result: results.next },
                ]),
                ...(grown.length
                  ? [
                      {
                        title: "How big a change they can handle",
                        parts: [
                          textOf("The same bugs each time, in a change that gets larger."),
                          { table: sizesTable(grown) },
                        ],
                      },
                    ]
                  : []),
              ],
            },
          ]
        : []),
      {
        title: "Background",
        sections: [
          {
            title: "What changed in the instructions",
            brief: changed
              ? count(changed, "change")
              : Object.values(changes).includes(null)
                ? "Not known"
                : "Nothing",
            parts: changesIn(data, nameOf),
          },
          { title: "What can be chance", parts: chanceIn(data) },
          {
            title: "Settings",
            brief: "Models, judges and instructions",
            parts: [
              {
                table: settingsTable(
                  [
                    { label: labels.base, evaluation: base },
                    { label: labels.next, evaluation: next },
                  ],
                  nameOf,
                ),
              },
            ],
          },
        ],
      },
    ],
  };
}

/** `auto-review-claude-opus-5-6-low-30-dec-2026-beside-claude-sonnet-5-6-low-30-dec-2026` */
export const comparisonFileOf = ({ base, next }: Pick<Data, "base" | "next">, nameOf: NameOf) =>
  fileOf(...partsOf(next, nameOf), "beside", ...partsOf(base, nameOf));

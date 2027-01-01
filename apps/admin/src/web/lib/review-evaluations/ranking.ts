/** Three or four evaluations of auto review beside each other, in words. */

import type { RankedReviews } from "@af/admin-api";
import type { Json } from "../api";
import {
  barOf,
  behindCell,
  bestOf,
  dayOf,
  distinct,
  textOf,
  times,
  type Decision,
  type ReportDocument,
  type ReportTable,
} from "../evaluations/document";
import { capital, count, formatDuration, formatNumber, formatShort, listOf } from "../format";
import { SEVERITY_WORDS } from "../review-words";
import { namesOf, titleOf } from "./names";
import { tokensOf } from "./results";
import {
  bugsTable,
  failedOf,
  MEASURES,
  settingsTable,
  sizesTable,
  timesSection,
  versionOf,
} from "./tables";
import type { NameOf } from "./versions";
import { CASE_GROUPS } from "./words";

type Data = Json<RankedReviews>;
type Result = NonNullable<Data["ranked"][number]["result"]>;
type Named = { label: string; result: Result }[];

/** What each is called: after what is not the same in them. */
function labelsOf({ differs, ranked }: Data, nameOf: NameOf): string[] {
  const all = ranked.map(({ evaluation }) => evaluation);
  const model = namesOf(all);
  const told = all.map((one) => versionOf(one, nameOf));
  const names = !differs.length
    ? all.map(titleOf)
    : differs.includes("model")
      ? all.map((one, at) =>
          differs.includes("instructions") ? `${model(one)}, ${told[at]}` : model(one),
        )
      : told.map(capital);
  return distinct(
    names,
    all.map(({ createdAt }) => dayOf(createdAt)),
  );
}

const UNKNOWN: Record<NonNullable<Data["unknown"]>, string> = {
  running: "Not all reviews of these evaluations are there yet.",
  mixed:
    "The instructions changed while one of them ran, so its reviews are not all alike. Run that one again.",
  judge:
    "They did not all have the same judge with the same instructions. For a fair comparison, use the same judge in all of them.",
  sizes: "All that they have in common are ever larger changes, which give no score.",
  gaps: "In one of them, too many reviews have no result, for reasons that say nothing about auto review. Let these run again first.",
  few: "They have too few pull requests in common. It takes at least five that all of them have reviewed.",
};

const alarmsOf = ({ falseAlarms }: Pick<Result, "falseAlarms">) =>
  MEASURES.falseAlarms.format(10 * falseAlarms);

function bestIn({ unknown, differs, ranked }: Data, labels: string[]): Decision {
  const question = "Which one reviews best?";
  const quiet = (answer: string, text: string): Decision => ({
    question,
    answer,
    tone: "quiet",
    text: [text],
  });
  if (unknown) return quiet("Cannot be said", UNKNOWN[unknown]);
  if (!differs.length)
    return quiet(
      "They are the same",
      "All have the same model and the same instructions. What differs between them shows how much chance does.",
    );
  if (!ranked[0]!.result?.score)
    return quiet(
      "Cannot be said",
      "None of the pull requests that all of them have reviewed has a planted bug, so there is no score.",
    );
  const tries = Math.min(...ranked.map(({ evaluation }) => evaluation.repeats));
  const both = differs.length > 1;
  const best = bestOf({
    question,
    labels,
    behind: ranked.map(({ behind }) => behind),
    unit: "in a score from 0 to 100",
    numbers: (at) => {
      const { bugs, ...result } = ranked[at]!.result!;
      return `finds ${formatNumber(bugs.count)} of ${count(bugs.of, "bug")} and raises ${alarmsOf(result)} false alarms in 10 reviews`;
    },
    toFindOut:
      tries < 3
        ? "To find out, run them with three tries for each pull request."
        : "To find out, run them with more tries or more pull requests.",
  });
  return both
    ? {
        ...best,
        text: [
          ...best.text,
          "Where both the model and the instructions differ, this cannot say which of them made the difference.",
        ],
      }
    : best;
}

function differIn({ differs, cases }: Data, labels: string[]): Decision {
  return {
    question: "What is not the same in them?",
    answer: differs.length ? capital(listOf(differs.map((what) => `the ${what}`))) : "Nothing",
    text: [
      `${listOf(labels)}.`,
      `All of them have reviewed ${count(cases, "pull request")} that were the same. Only these count here.`,
    ],
  };
}

function sideBySide({ ranked, unknown }: Data, labels: string[]): ReportTable {
  return {
    columns: [
      { label: "" },
      { label: "Score", number: true },
      { label: MEASURES.bugs.label, number: true },
      { label: MEASURES.falseAlarms.label, number: true },
      { label: MEASURES.failed.label, number: true },
      { label: MEASURES.tokens.label, number: true },
      { label: "Time for a review", number: true },
      ...(unknown ? [] : [{ label: "Beside the best" }]),
    ],
    rows: ranked.flatMap(({ result, behind }, at) =>
      result
        ? [
            [
              labels[at]!,
              result.score
                ? { text: String(Math.round(result.score.value)), share: result.score.value / 100 }
                : "–",
              barOf(result.bugs),
              alarmsOf(result),
              failedOf(result),
              formatShort(tokensOf(result)),
              formatDuration(1000 * result.seconds),
              ...(unknown ? [] : [behindCell(behind, at)]),
            ],
          ]
        : [],
    ),
  };
}

const groupsTable = (all: Named): ReportTable => ({
  columns: [
    { label: "Bugs found in" },
    { label: "Pull requests", number: true },
    ...all.map(({ label }) => ({ label, number: true })),
  ],
  rows: all[0]!.result.groups
    .filter(({ bugs }) => bugs.of)
    .map(({ group, cases }) => [
      CASE_GROUPS[group].label,
      formatNumber(cases),
      ...all.map(({ result }) => {
        const mine = result.groups.find((one) => one.group === group);
        return mine ? barOf(mine.bugs) : "–";
      }),
    ]),
});

/** The gravest ones are on the first page. */
const NAMED = 5;
const someTable = ({ some }: Data, labels: string[], most = Infinity): ReportTable => ({
  columns: [
    { label: "Severity" },
    { label: "Bug" },
    { label: "Pull request" },
    { label: "Found by" },
    { label: "Never found by" },
  ],
  rows: some
    .slice(0, most)
    .map(({ bug, title, found }) => [
      SEVERITY_WORDS[bug.severity].label,
      bug.title.replace(/\.$/, ""),
      title,
      listOf(labels.filter((_, at) => found[at])),
      listOf(labels.filter((_, at) => !found[at])),
    ]),
});

const chanceIn = ({ ranked }: Data, labels: string[]): string[] => {
  const tries = ranked.map(({ evaluation }) => evaluation.repeats);
  return [
    new Set(tries).size === 1
      ? `Each pull request was reviewed ${times(tries[0]!)} in all of them.`
      : `Each pull request was reviewed ${listOf(tries.map((many, at) => `${times(many)} by ${labels[at]}`))}.`,
    "Several tries of one count as their average.",
    "The best one is compared with each of the others on every pull request by itself, so it does not matter which of these are hard.",
    "Where it says that something can be chance, the same evaluations could come out the other way round.",
  ];
};

/** What three or four evaluations say side by side, from the answer down to the settings. */
export function rankingOf(data: Data, nameOf: NameOf): ReportDocument {
  const { unknown, ranked, cases, found, some } = data;
  const labels = labelsOf(data, nameOf);
  const all: Named = ranked.flatMap(({ result }, at) =>
    result ? [{ label: labels[at]!, result }] : [],
  );
  const bugs = found.all + found.none + some.length;
  const grown = all.filter(({ result }) => result.sizes.length);
  return {
    title: `${listOf(labels)} compared`,
    about: `${count(ranked.length, "evaluation")} of auto review beside each other, on the ${count(cases, "pull request")} that all of them have reviewed.`,
    decisions: [bestIn(data, labels), differIn(data, labels)],
    summary: [
      ...(all.length && cases
        ? [
            {
              title: "Side by side",
              parts: [
                ...(unknown
                  ? [
                      textOf(
                        "These numbers are what came out. For the reason above, they do not say which one is best.",
                      ),
                    ]
                  : []),
                { table: sideBySide(data, labels) },
              ],
            },
          ]
        : []),
      ...(bugs
        ? [
            {
              title: "Bugs that only some of them found",
              parts: [
                textOf(
                  `At least once, all of them found ${count(found.all, "bug")}, and none of them found ${formatNumber(found.none)}.`,
                  some.length
                    ? `${formatNumber(some.length)} ${some.length === 1 ? "was" : "were"} only found by some.`
                    : "There is none that only some of them found.",
                  some.length > NAMED && "These are the gravest.",
                ),
                ...(some.length ? [{ table: someTable(data, labels, NAMED) }] : []),
              ],
            },
          ]
        : []),
    ],
    details: [
      ...(all.length
        ? [
            {
              title: "More results",
              sections: [
                ...(bugs
                  ? [
                      { title: "By kind of pull request", parts: [{ table: groupsTable(all) }] },
                      { title: "By type of bug", parts: [{ table: bugsTable(all) }] },
                    ]
                  : []),
                ...(some.length > NAMED
                  ? [
                      {
                        title: "All bugs that only some of them found",
                        brief: count(some.length, "bug"),
                        parts: [{ table: someTable(data, labels) }],
                      },
                    ]
                  : []),
                ...timesSection(all),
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
          ].filter(({ sections }) => sections.length)
        : []),
      {
        title: "Background",
        sections: [
          { title: "What can be chance", parts: [{ list: chanceIn(data, labels) }] },
          {
            title: "Settings",
            brief: "Models, judges and instructions",
            parts: [
              {
                table: settingsTable(
                  ranked.map(({ evaluation }, at) => ({ label: labels[at]!, evaluation })),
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

/** Three or four evaluations of the chats beside each other, in words. */

import type { ComparedMoreChats } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "./api";
import { DIFFERENT } from "./chat-comparison";
import { chatsOf, chatTitleOf } from "./chat-evaluations";
import { chatSettings } from "./chat-report";
import {
  barOf,
  behindCell,
  bestOf,
  capital,
  dayOf,
  distinct,
  percent,
  times,
  type Decision,
  type ReportDocument,
  type ReportTable,
} from "./document";
import { listOf } from "./evaluations";
import { count, formatDuration, formatNumber, formatShort } from "./format";

type Data = Json<ComparedMoreChats>;

/** What each is called: after what is not the same in them. */
function labelsOf({ differs, ranked }: Data): string[] {
  const all = ranked.map(({ evaluation }) => evaluation);
  return distinct(
    all.map((one) => (differs.includes("model") ? modelName(one.model!) : chatTitleOf(one))),
    all.map(({ revision }) =>
      differs.includes("app") && revision ? `commit ${revision.slice(0, 8)}` : "",
    ),
    all.map(({ createdAt }) => dayOf(createdAt)),
  );
}

const UNKNOWN: Record<NonNullable<Data["unknown"]>, string> = {
  running: "Not all test chats of these evaluations are over yet.",
  graded:
    "They did not all use the same model for the person and the judge, with the same instructions. For a fair comparison, use the same ones in all of them.",
  few: "They have too few long chats in common. It takes at least five that all of them have held.",
  gaps: "In one of them, too many long chats have no result, for reasons that say nothing about the agent. Let these run again first.",
};

/** Without long chats in common, what is left to say is where everything works. */
function worksIn({ ranked, shared }: Data, labels: string[]): Decision {
  const full = labels.filter((_, at) => ranked[at]!.short?.count === shared.short);
  return {
    question: "In which of them does everything work?",
    answer:
      full.length === labels.length ? "In all of them" : full.length ? listOf(full) : "In none",
    text: [
      ...ranked.flatMap(({ short }, at) =>
        short && short.count < short.of
          ? [
              `${labels[at]}: ${formatNumber(short.count)} of ${count(short.of, "short chat")} ${short.count === 1 ? "works" : "work"}.`,
            ]
          : [],
      ),
      "They have no long chat in common, so this does not say which one works best with somebody.",
    ],
  };
}

function bestIn({ unknown, differs, ranked }: Data, labels: string[]): Decision {
  const question = "Which one handles long chats best?";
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
      "All have the same model and the same app. What differs between them shows how much chance does.",
    );
  const tries = Math.min(...ranked.map(({ evaluation }) => evaluation.tries));
  const best = bestOf({
    question,
    labels,
    behind: ranked.map(({ behind }) => behind),
    unit: "in long chats done right",
    numbers: (at) => `gets ${percent(ranked[at]!.score!.right.value)} of the chats right`,
    toFindOut:
      tries < 3
        ? "To find out, run them with three tries for each test chat."
        : "To find out, run them with more tries.",
  });
  return differs.includes("model") && differs.includes("app")
    ? {
        ...best,
        text: [
          ...best.text,
          "Where both the model and the app differ, this cannot say which of them made the difference.",
        ],
      }
    : best;
}

const differIn = ({ differs, shared }: Data, labels: string[]): Decision => ({
  question: "What is not the same in them?",
  answer: differs.length ? capital(listOf(differs.map((what) => DIFFERENT[what]))) : "Nothing",
  text: [
    `${listOf(labels)}.`,
    `All of them have held ${chatsOf(shared)} that ${shared.short + shared.long === 1 ? "was" : "were"} the same. Only these count here.`,
  ],
});

function sideBySide({ ranked, unknown, shared }: Data, labels: string[]): ReportTable {
  return {
    columns: [
      { label: "" },
      ...(shared.long
        ? [
            { label: "Long chats done right", number: true },
            { label: "Requirements met", number: true },
          ]
        : []),
      ...(shared.short ? [{ label: "Short chats that work", number: true }] : []),
      ...(shared.long
        ? [
            { label: "Time for an answer", number: true },
            { label: "Tokens for a chat", number: true },
          ]
        : []),
      ...(unknown ? [] : [{ label: "Beside the best" }]),
    ],
    rows: ranked.map(({ score, pace, short, behind }, at) => [
      labels[at]!,
      ...(shared.long
        ? [
            score ? { text: percent(score.right.value), share: score.right.value / 100 } : "–",
            score ? barOf(score.met) : "–",
          ]
        : []),
      ...(shared.short ? [short ? barOf(short) : "–"] : []),
      ...(shared.long
        ? [
            pace ? formatDuration(1000 * pace.seconds) : "–",
            pace ? formatShort(Math.round(pace.tokens)) : "–",
          ]
        : []),
      ...(unknown ? [] : [behindCell(behind, at)]),
    ]),
  };
}

const someTable = ({ some }: Data, labels: string[]): ReportTable => ({
  columns: [
    { label: "Test chat" },
    { label: "Kind" },
    ...labels.map((label) => ({ label: `Tries right: ${label}`, number: true })),
  ],
  rows: some
    .toSorted((a, b) => Number(b.long) - Number(a.long))
    .map(({ title, long, tries }) => [
      title,
      long ? "Long" : "Short",
      ...tries.map(({ count, of }) => `${formatNumber(count)} of ${formatNumber(of)}`),
    ]),
});

function qualitiesTable({ ranked }: Data, labels: string[]): ReportTable {
  return {
    columns: [{ label: "" }, ...labels.map((label) => ({ label, number: true }))],
    rows: ranked[0]!.score!.qualities.map(({ quality, name }) => [
      name,
      ...ranked.map(({ score }) => {
        const mine = score?.qualities.find((one) => one.quality === quality);
        return mine ? barOf(mine) : "–";
      }),
    ]),
  };
}

const chanceIn = ({ ranked }: Data, labels: string[]): string[] => {
  const tries = ranked.map(({ evaluation }) => evaluation.tries);
  return [
    new Set(tries).size === 1
      ? `Each test chat was held ${times(tries[0]!)} in all of them.`
      : `Each test chat was held ${listOf(tries.map((many, at) => `${times(many)} with ${labels[at]}`))}.`,
    "Several tries of one count as their average.",
    "The best one is compared with each of the others on every test chat by itself, so it does not matter which of these are hard.",
    "Where it says that something can be chance, the same evaluations could come out the other way round.",
  ];
};

/** What three or four evaluations say side by side, from the answer down to the settings. */
export function chatRankingOf(data: Data): ReportDocument {
  const { unknown, ranked, shared, same, some } = data;
  const labels = labelsOf(data);
  const held = shared.short + shared.long;
  return {
    title: `${listOf(labels)} compared`,
    about: `${count(ranked.length, "evaluation")} of the chats beside each other, on the ${chatsOf(shared)} that all of them have held.`,
    decisions: [
      shared.long || !held ? bestIn(data, labels) : worksIn(data, labels),
      differIn(data, labels),
    ],
    summary: held
      ? [
          {
            title: "Side by side",
            parts: [
              ...(unknown && shared.long
                ? [
                    {
                      text: "These numbers are what came out. For the reason above, they do not say which one is best.",
                    },
                  ]
                : []),
              { table: sideBySide(data, labels) },
            ],
          },
          {
            title: "Test chats that only some of them did right",
            parts: [
              {
                text: `All of them did ${formatNumber(same.right)} right, and none of them did ${formatNumber(same.wrong)}.${
                  some.length ? "" : " There is none that only some of them did."
                }`,
              },
              ...(some.length ? [{ table: someTable(data, labels) }] : []),
            ],
          },
        ]
      : [],
    details: [
      {
        title: "Background",
        sections: [
          ...(ranked[0]!.score
            ? [
                {
                  title: "The long chats by what they show",
                  brief: "All that had to hold, in groups",
                  parts: [{ table: qualitiesTable(data, labels) }],
                },
              ]
            : []),
          { title: "What can be chance", parts: [{ list: chanceIn(data, labels) }] },
          {
            title: "Settings",
            brief: "Models and the commit of the app",
            parts: [
              {
                table: chatSettings(
                  ranked.map(({ evaluation }, at) => ({ label: labels[at]!, evaluation })),
                ),
              },
            ],
          },
        ],
      },
    ],
  };
}

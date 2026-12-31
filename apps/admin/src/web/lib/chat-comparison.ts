/** Two evaluations of the chats head to head, in words. */

import type {
  ChatDifference,
  ChatMeasure,
  ChatMeasured,
  ComparedChats,
  NamedChatRef,
} from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "./api";
import { chatsOf, chatTitleOf } from "./chat-evaluations";
import { chatFileOf, chatSettings } from "./chat-report";
import {
  barOf,
  dayOf,
  percent,
  times,
  type Decision,
  type ReportCell,
  type ReportDocument,
  type ReportTable,
} from "./document";
import { listOf } from "./evaluations";
import { count, formatDuration, formatNumber, formatShort } from "./format";

type Data = Json<ComparedChats>;
type Labels = Record<"base" | "next", string>;

/** What the two are called: after what is not the same in them. */
function labelsOf({ differs, base, next }: Data): Labels {
  if (differs.includes("model")) {
    const [was, now] = [base, next].map(({ model }) => modelName(model!));
    if (was !== now) return { base: was!, next: now! };
    // The same model from two providers.
    return { base: base.model!, next: next.model! };
  }
  if (chatTitleOf(base) !== chatTitleOf(next))
    return { base: chatTitleOf(base), next: chatTitleOf(next) };
  return { base: "The older one", next: "The newer one" };
}
/** The same name within a sentence. Those of models stay as they are. */
const within = (label: string) => label.replace(/^The\b/, "the");

const MEASURES: Record<ChatMeasure, { label: string; format: (value: number) => string }> = {
  right: { label: "Chats done right", format: percent },
  met: { label: "Requirements met", format: percent },
  seconds: { label: "Time for an answer", format: (value) => formatDuration(1000 * value) },
  tokens: { label: "Tokens for a chat", format: (value) => formatShort(Math.round(value)) },
};
const isBetter = ({ measure, base, next }: ChatMeasured) =>
  next > base === (measure === "right" || measure === "met");
const SAME = 1e-9;
const points = (by: number) => (by < 0.5 ? "less than a point" : count(Math.round(by), "point"));

function differenceIn(one: ChatMeasured): ReportCell {
  const { measure, base, next, tied } = one;
  if (Math.abs(next - base) < SAME) return "The same";
  if (tied) return "Can be chance";
  const by = Math.abs(next - base);
  const more = next > base ? "more" : "less";
  return {
    text:
      measure === "right" || measure === "met"
        ? `${points(by)} ${more}`
        : base
          ? `${percent((100 * by) / base)} ${more}`
          : more,
    tone: isBetter(one) ? "good" : "bad",
  };
}

const UNKNOWN: Record<NonNullable<Data["unknown"]>, string> = {
  running: "Not all test chats of the two are over yet.",
  graded:
    "These two used a different model for the person or the judge, or gave them different instructions. For a fair comparison, use the same ones in both.",
  few: "The two have too few long chats in common. It takes at least five.",
  gaps: "Too many long chats have no result, for reasons that say nothing about the agent. Let these run again first.",
};
/** So much less is worth a word. */
const WORTH = 0.1;

function betterIn(data: Data, labels: Labels): Decision {
  const { unknown, differs, measures, base, next } = data;
  const question = "Which one handles long chats better?";
  if (unknown)
    return { question, answer: "Cannot be said", tone: "quiet", text: [UNKNOWN[unknown]] };
  const of = (name: ChatMeasure) => measures.find(({ measure }) => measure === name)!;
  const [right, met] = [of("right"), of("met")];
  const cheaper = (["tokens", "seconds"] as const).flatMap((name) => {
    const one = of(name);
    const [low, high] = [one.base, one.next].toSorted((a, b) => a - b);
    if (one.tied || !high || 1 - low! / high < WORTH) return [];
    const less = percent(100 * (1 - low! / high));
    const who = labels[one.next < one.base ? "next" : "base"];
    return [
      name === "tokens"
        ? `${who} uses ${less} fewer tokens.`
        : `${who} answers in ${less} less time.`,
    ];
  });
  /** Chats done right are what counts. Where these are too close, all that had to hold can tell more. */
  const lead = [right, met].find(({ tied }) => !tied);
  if (!lead) {
    const tries = Math.min(base.tries, next.tries);
    const [one, other] = [percent(right.base), percent(right.next)];
    return {
      question,
      answer: differs.length ? "Too close to tell" : "They are the same",
      ...(differs.length ? {} : { tone: "quiet" }),
      text: [
        differs.length
          ? one === other
            ? `Both get ${one} of the chats right.`
            : `They get ${one} and ${other} of the chats right. With so few chats, chance can make that difference.`
          : "Both have the same model and the same app. What differs between them shows how much chance does.",
        ...cheaper,
        ...(differs.length && tries < 3
          ? [
              `To find out, run both with three tries for each test chat. Here ${tries === 1 ? "one try is all that both have" : "there were two"}.`,
            ]
          : []),
      ],
    };
  }
  const [won, lost] =
    lead.next > lead.base ? (["next", "base"] as const) : (["base", "next"] as const);
  return {
    question,
    answer: labels[won],
    text: [
      `It gets ${percent(right[won])} of the chats right, and the other one ${percent(right[lost])}.`,
      `Of all that had to hold, ${percent(met[won])} did, and with the other one ${percent(met[lost])}.`,
      ...cheaper,
      ...(differs.includes("model") && differs.includes("app")
        ? [
            "The model and the app both differ, so this cannot say which of them made the difference.",
          ]
        : []),
    ],
  };
}

export const DIFFERENT: Record<ChatDifference, string> = {
  model: "the model",
  app: "the app",
  person: "who plays the person",
  judge: "who grades",
  roles: "what the person and the judge are told",
};

function differIn({ differs, base, next, shared }: Data): Decision {
  const said = listOf(differs.map((what) => DIFFERENT[what]));
  const pushed = [base, next].some(({ revision }) => revision?.includes("+"));
  return {
    question: "What is not the same in them?",
    answer: said ? said[0]!.toUpperCase() + said.slice(1) : "Nothing",
    text: [
      ...(differs.includes("app")
        ? [
            base.revision === next.revision && pushed
              ? "Both had changes that were not committed, and nobody knows whether these were the same."
              : `The app was at commit ${listOf([base, next].map(({ revision }) => (revision ? `\`${revision}\`` : "that is not known")))}.`,
          ]
        : []),
      `Both have held ${chatsOf(shared)} that ${shared.short + shared.long === 1 ? "was" : "were"} the same. Only these count here.`,
    ],
  };
}

function sideBySide({ measures, unknown }: Data, labels: Labels): ReportTable {
  return {
    columns: [
      { label: "Long chats" },
      { label: labels.base, number: true },
      { label: labels.next, number: true },
      ...(unknown ? [] : [{ label: "Difference" }]),
    ],
    rows: measures.map((one) => {
      const { label, format } = MEASURES[one.measure];
      return [label, format(one.base), format(one.next), ...(unknown ? [] : [differenceIn(one)])];
    }),
  };
}

const qualitiesTable = (
  { base, next }: NonNullable<Data["scores"]>,
  labels: Labels,
): ReportTable => ({
  columns: [
    { label: "" },
    { label: labels.base, number: true },
    { label: labels.next, number: true },
  ],
  rows: next.qualities.map((now) => {
    const was = base.qualities.find(({ quality }) => quality === now.quality);
    return [now.name, was ? barOf(was) : "–", barOf(now)];
  }),
});

const onlyTable = ({ only }: Data, labels: Labels): ReportTable => {
  const share = ({ count, of }: NamedChatRef["base"]) =>
    `${formatNumber(count)} of ${formatNumber(of)}`;
  const row = (by: string) => (one: NamedChatRef) => [
    one.title,
    one.long ? "Long" : "Short",
    by,
    share(one.base),
    share(one.next),
  ];
  return {
    columns: [
      { label: "Test chat" },
      { label: "Kind" },
      { label: "Only right with" },
      { label: `Tries right: ${labels.base}`, number: true },
      { label: `Tries right: ${labels.next}`, number: true },
    ],
    rows: [...only.base.map(row(labels.base)), ...only.next.map(row(labels.next))].toSorted(
      ([, a], [, b]) => String(a).localeCompare(String(b)),
    ),
  };
};

const chanceIn = ({ base, next, measures }: Data): string[] => {
  const chances = measures.flatMap(({ measure, chance }) =>
    chance && (measure === "right" || measure === "met")
      ? [`${points(chance)} in ${MEASURES[measure].label.toLowerCase()}`]
      : [],
  );
  return [
    `Each test chat was held ${
      base.tries === next.tries
        ? `${times(next.tries)} in both`
        : `${times(base.tries)} in one and ${times(next.tries)} in the other`
    }. Several tries of one count as their average.`,
    "The two are compared on each test chat by itself, so it does not matter which of them are hard.",
    ...(chances.length ? [`Differences of up to ${listOf(chances)} can be chance.`] : []),
  ];
};

/** What two evaluations say side by side, from the answer down to the settings. */
export function chatComparisonOf(data: Data): ReportDocument {
  const { base, next, shared, unknown, scores, only, same, measures } = data;
  const labels = labelsOf(data);
  const apart = only.base.length + only.next.length;
  return {
    title: `${labels.next} beside ${within(labels.base)}`,
    about: `Evaluation “${chatTitleOf(next)}” of ${dayOf(next.createdAt)} beside “${chatTitleOf(base)}” of ${dayOf(base.createdAt)}, on the ${chatsOf(shared)} that both have held.`,
    decisions: [betterIn(data, labels), differIn(data)],
    summary: [
      ...(measures.length
        ? [
            {
              title: "Side by side",
              parts: [
                ...(unknown
                  ? [
                      {
                        text: "These numbers are what came out. For the reason above, they do not say who is better.",
                      },
                    ]
                  : []),
                { table: sideBySide(data, labels) },
              ],
            },
          ]
        : []),
      {
        title: "Test chats that only one of them did right",
        parts: [
          {
            text: `Both did ${formatNumber(same.right)} right, and neither did ${formatNumber(same.wrong)}.${
              apart ? "" : " There is none that only one of them did."
            }`,
          },
          ...(apart ? [{ table: onlyTable(data, labels) }] : []),
        ],
      },
    ],
    details: [
      {
        title: "Background",
        sections: [
          ...(scores
            ? [
                {
                  title: "The long chats by what they show",
                  brief: "All that had to hold, in groups",
                  parts: [{ table: qualitiesTable(scores, labels) }],
                },
              ]
            : []),
          { title: "What can be chance", parts: [{ list: chanceIn(data) }] },
          {
            title: "Settings",
            brief: "Models and the commit of the app",
            parts: [
              {
                table: chatSettings([
                  { label: labels.base, evaluation: base },
                  { label: labels.next, evaluation: next },
                ]),
              },
            ],
          },
        ],
      },
    ],
  };
}

/** `chats-claude-opus-5-6-30-dec-2026-beside-chats-claude-sonnet-5-6-29-dec-2026` */
export const chatComparisonFileOf = ({ base, next }: Pick<Data, "base" | "next">) =>
  `${chatFileOf(next)}-beside-${chatFileOf(base)}`;

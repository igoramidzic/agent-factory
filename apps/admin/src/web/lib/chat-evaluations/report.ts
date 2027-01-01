/** The report on one evaluation of the chats, in words: whether everything works, how well a model
 * handles long chats, and how far that can be trusted. */

import type { ChatMiss, ChatReport, ReportedChats } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import {
  barOf,
  dayOf,
  figureOf,
  percent,
  slugOf,
  textOf,
  times,
  type Decision,
  type Figure,
  type ReportDocument,
  type ReportPart,
  type ReportSection,
  type ReportTable,
} from "../evaluations/document";
import { count, formatDuration, formatNumber, formatShare, formatShort } from "../format";
import { to } from "../links";
import { chatsOf, chatTitleOf } from "./names";
import { CHAT_OBSTACLES, shortText, standingWord } from "./words";

type Data = Json<ChatReport>;
type Long = NonNullable<Data["long"]>;
type Evaluation = Json<ReportedChats>;

const OPEN = "Not all test chats are over yet.";

/** Whether everything works, which only the short chats can tell. */
function worksIn({ evaluation, short }: Data): Decision {
  const question = "Does everything work?";
  if (!short)
    return {
      question,
      answer: "Not tested",
      tone: "quiet",
      text: [
        "This evaluation has no short chats. They reach every tool once and see whether it works.",
      ],
    };
  const { tally, passed, tools } = short;
  const failing = tools.filter(({ state }) => state === "fails").length;
  const answer: Pick<Decision, "answer" | "tone"> = tally.broken
    ? { answer: "No", tone: "bad" }
    : passed
      ? { answer: "Yes", tone: "good" }
      : { answer: "Cannot be said", tone: "quiet" };
  return {
    question,
    ...answer,
    text: [
      ...(evaluation.state === "finished" ? [] : [OPEN]),
      ...shortText(tally),
      ...(failing ? [`${count(failing, "tool")} never gave an answer.`] : []),
    ],
  };
}

/** What tells how well it works with somebody. */
function wellIn({ evaluation, long }: Data): Decision {
  const question = "How well does it handle long chats?";
  if (!long)
    return {
      question,
      answer: "Not tested",
      tone: "quiet",
      text: [
        evaluation.chats.long
          ? "None of its long chats is graded yet."
          : "This evaluation has no long chats. In them, somebody works on something with the agent for several messages.",
      ],
    };
  const { right, tries, met, unclear } = long.score;
  return {
    question,
    answer: `It gets ${percent(right.value)} of them right`,
    text: [
      ...(evaluation.state === "finished" ? [] : [OPEN]),
      `${formatNumber(tries.count)} of ${count(tries.of, "chat")} had nothing wrong in it. One thing that does not hold is enough to count as not right.`,
      ...(met.of ? [`Of all that had to hold, ${formatShare(met.count, met.of)} did.`] : []),
      `With other chats like these, it would mostly get between ${Math.round(right.low)}% and ${Math.round(right.high)}% right.`,
      ...(unclear
        ? [
            `${count(unclear, "grade")} ${unclear === 1 ? "waits" : "wait"} for a person and ${unclear === 1 ? "does" : "do"} not count yet.`,
          ]
        : []),
    ],
  };
}

const knownOf = ({ good, bad }: NonNullable<NonNullable<Data["judge"]>["tested"]>) => ({
  count: good.count + bad.count,
  of: good.of + bad.of,
});

/** Whether somebody has looked after the judge. */
function gradesIn({ judge }: Data & { judge: NonNullable<Data["judge"]> }): Decision {
  const question = "Can the grades be trusted?";
  const { model, itself, tested, sample } = judge;
  const text = [
    `What the test itself can see needs no judge. ${modelName(model)} graded the rest.`,
    ...(itself ? ["It is also the agent, so it graded its own chats. That can favour it."] : []),
  ];
  const onKnown =
    tested &&
    `Of ${count(tested.pairs.of, "pair")} of chats whose grade is known, it got both right in ${formatNumber(tested.pairs.count)}.`;
  if (sample.of)
    return {
      question,
      answer: `People agreed with ${formatNumber(sample.count)} of ${count(sample.of, "grade")}`,
      text: [...text, ...(onKnown ? [onKnown] : [])],
    };
  const open = sample.size ? ["Nobody has checked the grades of this evaluation by hand yet."] : [];
  return tested
    ? {
        question,
        answer: `It is right about ${formatShare(knownOf(tested).count, knownOf(tested).of)} of known grades`,
        text: [...text, onKnown!, ...open],
      }
    : {
        question,
        answer: "Not checked yet",
        tone: "warn",
        text: [...text, "It was not tried on chats whose grade is known.", ...open],
      };
}

function figuresIn({ score, pace }: Long): Figure[] {
  const { right, tries, met, steady, qualities } = score;
  return [
    {
      label: "Chats done right",
      value: percent(right.value),
      hint: `${formatNumber(tries.count)} of ${formatNumber(tries.of)}`,
      share: right.value / 100,
    },
    ...(met.of ? [figureOf("Requirements met", met)] : []),
    ...(steady?.of ? [figureOf("Right in every try", steady, "test chats")] : []),
    ...qualities.flatMap(({ name, count, of }) => (of ? [figureOf(name, { count, of })] : [])),
    ...(pace
      ? [
          {
            label: "Time for an answer",
            value: formatDuration(1000 * pace.seconds),
            hint: `with ${formatNumber(Math.round(pace.messages))} messages in a chat`,
          },
          {
            label: "Tokens for a chat",
            value: formatShort(Math.round(pace.tokens)),
            hint: "of the agent alone",
          },
        ]
      : []),
  ];
}

const chatsTable = ({ rows }: Long): ReportTable => ({
  columns: [
    { label: "Long chat" },
    { label: "Result" },
    { label: "Done right", number: true },
    { label: "Requirements met", number: true },
  ],
  rows: rows.map(({ title, state, right, met }) => {
    const { label, tone } = standingWord({ state, long: true });
    return [
      title,
      { text: label, tone },
      right.of ? `${formatNumber(right.count)} of ${formatNumber(right.of)}` : "–",
      barOf(met),
    ];
  }),
});

/** What to look at first is on the first page. */
const MISSED = 5;
const missedTable = (missed: ChatMiss[]): ReportTable => ({
  columns: [{ label: "What did not hold" }, { label: "Long chat" }, { label: "Why" }],
  rows: missed.map(({ text, title, because, tries }) => [
    tries.of > 1 ? `${text} (${formatNumber(tries.count)} of ${formatNumber(tries.of)})` : text,
    title,
    because,
  ]),
});

function wrongIn({ wrong }: NonNullable<Data["short"]>): ReportPart[] {
  if (!wrong.length) return [{ text: "None. Every short chat worked at once, each time." }];
  return [
    {
      table: {
        columns: [{ label: "Short chat" }, { label: "Result" }, { label: "What was wrong" }],
        rows: wrong.map((row) => {
          const { label, tone } = standingWord(row);
          return [
            row.title,
            { text: row.newly ? `${label}, and worked before` : label, tone },
            row.problem ?? "–",
          ];
        }),
      },
    },
  ];
}

const areasTable = ({ areas }: NonNullable<Data["short"]>): ReportTable => ({
  columns: [{ label: "What it is about" }, { label: "Work", number: true }],
  rows: areas.map(({ name, ...share }) => [name, barOf(share)]),
});

function toolsIn({ tools }: NonNullable<Data["short"]>): ReportPart[] {
  const named = (state: (typeof tools)[number]["state"]) =>
    tools.filter((tool) => tool.state === state);
  const line = (some: typeof tools) => some.map(({ tool }) => `\`${tool}\``).join(", ");
  const [works, fails, unused] = [named("works"), named("fails"), named("unused")];
  const never = tools.filter(({ state, note }) => state === "left" && note);
  return [
    textOf(
      `${formatNumber(works.length)} of the ${count(works.length + fails.length + unused.length, "tool")} that the agent was to use gave an answer.`,
    ),
    {
      list: [
        ...(fails.length ? [`Every call failed: ${line(fails)}.`] : []),
        ...(unused.length ? [`Nobody called: ${line(unused)}.`] : []),
        ...never.map(({ tool, note }) => `No test chat asks for \`${tool}\`. ${note}`),
      ],
    },
  ].filter((part) => !("list" in part) || part.list?.length);
}

const trustIn = ({ judge }: Data & { judge: NonNullable<Data["judge"]> }): ReportPart[] => {
  const { model, itself, tested, sample } = judge;
  const shown = ({ count, of }: { count: number; of: number }) => formatShare(count, of);
  return [
    textOf(
      `${modelName(model)} is the judge. It gets one requirement at a time, with the whole chat and all that was there afterwards, and has to quote what it goes by. It is not told which model answered.`,
    ),
    {
      list: [
        tested
          ? `It was tried on ${count(knownOf(tested).of, "chat")} whose grade is known, in pairs that only differ in what the requirement is about. It recognised ${shown(tested.good)} of those where it holds and ${shown(tested.bad)} of those where it does not.`
          : "It was not tried on chats whose grade is known. Trying it as a judge would show how often it is right.",
        !sample.size
          ? "There is no grade to check by hand."
          : sample.of
            ? `People checked ${formatNumber(sample.of)} of ${count(sample.size, "grade")} that were picked at random, and agreed with ${formatNumber(sample.count)} of them.`
            : "Nobody has checked its grades by hand yet.",
        ...(itself
          ? ["It is also the agent, so it graded its own chats. That can favour it."]
          : []),
      ],
    },
  ];
};

function chanceIn({ evaluation: { tries }, long }: Data): ReportPart[] {
  return [
    {
      list: [
        `It held each long chat ${times(tries)}. ${
          tries > 1
            ? "What is shown is the average."
            : "A model does not say the same twice, so with one try a chat that went well can be luck. Three tries show what it does each time."
        }`,
        ...(long
          ? [
              `There are ${formatNumber(long.rows.length)} long chats here, so the result can be off by many points. With other chats like these, it would mostly lie between ${Math.round(long.score.right.low)}% and ${Math.round(long.score.right.high)}%.`,
            ]
          : []),
        "Whether another model or a change of the app does better is a question for a comparison of two evaluations.",
      ],
    },
  ];
}

function personIn({ evaluation: { person }, long }: Data): ReportPart[] {
  return [
    textOf(
      `${modelName(person!)} played the person in the long chats. It knows who they are, what they want and what they only say when asked. Their first message is always the same, and it does not know what is graded.`,
      long!.recast
        ? `It did not keep to that ${long!.recast === 1 ? "once" : `${formatNumber(long!.recast)} times`}. Those chats were held again and do not count.`
        : "It kept to that each time.",
      "Another model would write otherwise, so compare evaluations with the same one only.",
    ),
  ];
}

function coverageIn({ evaluation: { chats }, there }: Data): ReportPart[] {
  const row = (label: string, some: number, all: number, text: string) => [
    label,
    some === all ? formatNumber(some) : `${formatNumber(some)} of ${formatNumber(all)}`,
    text,
  ];
  return [
    {
      table: {
        columns: [
          { label: "Kind" },
          { label: "Test chats", number: true },
          { label: "What they are" },
        ],
        rows: [
          row(
            "Short",
            chats.short,
            there.short,
            "One or a few fixed messages, each about one thing that the app can do. The test itself sees whether it did it.",
          ),
          row(
            "Long",
            chats.long,
            there.long,
            "Somebody works on something with the agent for many messages. A judge grades what the test cannot see.",
          ),
        ],
      },
    },
  ];
}

const LIMITS: ReportPart[] = [
  {
    list: [
      "The repositories, issues and people in the test chats are made up, and smaller than real ones.",
      "The long chats were written to be hard, so real chats go better than these.",
      "The person is played by a model. It is more patient and writes more clearly than people do.",
      "It says nothing about chats that go on for days, or about many people at once.",
    ],
  },
];

const obstaclesIn = ({ obstacles }: Data): ReportPart[] =>
  obstacles.length
    ? [
        { text: "Something else kept these from a result. They do not count." },
        {
          table: {
            columns: [{ label: "Why" }, { label: "Test chats", number: true }],
            rows: obstacles.map(({ reason, chats }) => [
              CHAT_OBSTACLES[reason],
              formatNumber(chats),
            ]),
          },
        },
      ]
    : [{ text: "None. Every test chat came to a result." }];

/** How each evaluation was set up, one beside the other. */
export function chatSettings(columns: { label: string; evaluation: Evaluation }[]): ReportTable {
  const row = (label: string, say: (one: Evaluation) => string) => [
    label,
    ...columns.map(({ evaluation }) => say(evaluation)),
  ];
  const name = (model: string | null) => (model ? modelName(model) : "–");
  return {
    columns: [{ label: "" }, ...columns.map(({ label }) => ({ label }))],
    rows: [
      row("Evaluation", chatTitleOf),
      row("Agent", ({ model }) => name(model)),
      row("Person", ({ person }) => name(person)),
      row("Judge", ({ judge }) => name(judge)),
      row("Commit of the app", ({ revision }) => (revision ? `\`${revision}\`` : "–")),
      row("Test chats", ({ chats }) => chatsOf(chats)),
      row("Tries for each", ({ tries }) => formatNumber(tries)),
      row("Started", ({ createdAt }) => dayOf(createdAt)),
      row("Last result", ({ lastAt }) => (lastAt ? dayOf(lastAt) : "–")),
    ],
  };
}

const weakestIn = ({ score: { qualities } }: Long): string | undefined => {
  const [least, ...others] = qualities
    .filter(({ of }) => of)
    .toSorted((a, b) => a.count / a.of - b.count / b.of);
  return least && others.length
    ? `Weakest: ${least.name.toLowerCase()}, ${percent((100 * least.count) / least.of)}`
    : undefined;
};

/** What the report says, from the answers down to the settings. */
export function chatDocumentOf(report: Data): ReportDocument {
  const { evaluation, short, long, judge, obstacles } = report;
  const missed = long?.missed ?? [];
  const failed = obstacles.reduce((sum, { chats }) => sum + chats, 0);
  const shortSections: ReportSection[] = short
    ? [
        {
          title: "Short chats that are broken or not steady",
          brief: short.wrong.length ? count(short.wrong.length, "chat") : "None",
          parts: wrongIn(short),
        },
        {
          title: "Short chats by what they are about",
          brief: `${count(short.areas.length, "part")} of the app`,
          parts: [{ table: areasTable(short) }],
        },
        {
          title: "Tools",
          brief: `${formatNumber(short.tools.filter(({ state }) => state === "works").length)} gave an answer`,
          parts: toolsIn(short),
        },
      ]
    : [];
  return {
    title: `Chats with ${modelName(evaluation.model!)}`,
    about: `Evaluation “${chatTitleOf(evaluation)}” of ${dayOf(evaluation.createdAt)}, on ${chatsOf(evaluation.chats)}${evaluation.tries > 1 ? `, ${times(evaluation.tries)} each` : ""}.`,
    decisions: [
      worksIn(report),
      wellIn(report),
      ...(judge ? [gradesIn({ ...report, judge })] : []),
    ],
    summary: long
      ? [
          { title: "The numbers of the long chats", parts: [{ figures: figuresIn(long) }] },
          {
            title: missed.length > MISSED ? "What mostly went wrong" : "What went wrong",
            parts: missed.length
              ? [{ table: missedTable(missed.slice(0, MISSED)) }]
              : [{ text: "Nothing. All that had to hold in the long chats did." }],
          },
        ]
      : shortSections.slice(0, 1),
    details: [
      {
        title: "More results",
        sections: [
          ...(long
            ? [
                {
                  title: "Every long chat",
                  brief: weakestIn(long),
                  parts: [{ table: chatsTable(long) }],
                },
              ]
            : []),
          ...(missed.length > MISSED
            ? [
                {
                  title: "All that went wrong in the long chats",
                  brief: count(missed.length, "requirement"),
                  parts: [{ table: missedTable(missed) }],
                },
              ]
            : []),
          // Without long chats, what is wrong with the short ones is on the first page.
          ...(long ? shortSections : shortSections.slice(1)),
          {
            title: "Test chats without a result",
            brief: failed ? count(failed, "chat") : "None",
            parts: obstaclesIn(report),
          },
        ],
      },
      {
        title: "Can these numbers be trusted?",
        sections: [
          ...(judge
            ? [
                {
                  title: "Who graded the long chats",
                  brief: judge.sample.of
                    ? `People agreed with ${formatNumber(judge.sample.count)} of ${count(judge.sample.of, "grade")}`
                    : "Nobody has checked its grades yet",
                  parts: trustIn({ ...report, judge }),
                  ...(judge.sample.size && {
                    link: {
                      label: "Check some of its grades",
                      to: to.chatGrading({ filter: "sample", evaluation: evaluation.id }),
                    },
                  }),
                },
                {
                  title: "Who played the person",
                  brief: modelName(evaluation.person!),
                  parts: personIn(report),
                },
              ]
            : []),
          {
            title: "What can be chance",
            brief: `${evaluation.tries === 1 ? "One try" : `${formatNumber(evaluation.tries)} tries`} for each test chat`,
            parts: chanceIn(report),
          },
          {
            title: "What was tested",
            brief: chatsOf(evaluation.chats),
            parts: coverageIn(report),
          },
          {
            title: "What this does not say",
            brief: "Test chats are no proof for real ones",
            parts: LIMITS,
          },
        ],
      },
      {
        title: "Background",
        sections: [
          {
            title: "Settings",
            brief: "Models and the commit of the app",
            parts: [{ table: chatSettings([{ label: "This evaluation", evaluation }]) }],
          },
        ],
      },
    ],
  };
}

/** `chats-claude-opus-5-6-30-dec-2026` */
export const chatFileOf = ({ model, createdAt }: Pick<Evaluation, "model" | "createdAt">) =>
  slugOf("chats", modelName(model!), dayOf(createdAt));

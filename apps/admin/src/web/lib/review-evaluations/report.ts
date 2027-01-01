/** The report on one evaluation, in words: how well one model reviews, and how far that can be
 * trusted. */

import type { Report, ReportedBug, Share } from "@af/admin-api";
import { modelName } from "@af/core/model-name";
import type { Json } from "../api";
import {
  barOf,
  dayOf,
  figureOf,
  percent,
  shareOf,
  textOf,
  times,
  type Decision,
  type Figure,
  type ReportDocument,
  type ReportPart,
  type ReportTable,
} from "../evaluations/document";
import { count, formatDuration, formatNumber, formatShare, formatShort, listOf } from "../format";
import { to } from "../links";
import { OBJECTIONS, SEVERITY_WORDS } from "../review-words";
import { calledAlone, contenderKey, titleOf } from "./names";
import { handledBy, tokensOf } from "./results";
import {
  bugsTable,
  failedOf,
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
import { CASE_GROUPS, OBSTACLES, SHORTFALLS } from "./words";

type Data = Json<Report>;

/** How many there are. An average for each review would mostly be less than one. */
const alarmsIn = ({ falseAlarms, reviews }: Data["result"]) => Math.round(falseAlarms * reviews);

/** How well it reviews, as far as the reviews that are there say. */
function qualityIn({ evaluation, result }: Data): Decision {
  const question = "How well does it review?";
  const { score, bugs, reviews, unfinished } = result;
  const open = evaluation.state === "finished" ? [] : ["Not all reviews are there yet."];
  if (!reviews)
    return {
      question,
      answer: "Cannot be said",
      tone: "quiet",
      text: [
        ...open,
        "This evaluation only had the same bugs in ever larger changes, which give no score.",
      ],
    };
  const alarms = `${count(alarmsIn(result), "false alarm")} in ${count(reviews, "review")}`;
  const failed = unfinished
    ? [`${count(unfinished, "review")} of ${formatNumber(reviews)} came to no result.`]
    : [];
  if (!score)
    return {
      question,
      answer: `It raises ${alarms}`,
      text: [
        ...open,
        "None of these pull requests has a planted bug, so there is no score.",
        ...failed,
      ],
    };
  return {
    question,
    answer: `It finds ${percent((100 * bugs.count) / bugs.of)} of the bugs`,
    text: [
      ...open,
      `It raises ${alarms}.`,
      `Its score is ${Math.round(score.value)} of 100. On other pull requests like these, it would mostly lie between ${Math.round(score.low)} and ${Math.round(score.high)}.`,
      ...failed,
    ],
  };
}

/** Whether somebody has looked after the judge, which all of the numbers rest on. */
function gradesIn({ judge: { model, itself, tested, sample } }: Data): Decision {
  const question = "Can the grades be trusted?";
  if (!model) return { question, answer: "No grades yet", tone: "quiet", text: [] };
  const known = tested && {
    count: tested.right.count + tested.wrong.count,
    of: tested.right.of + tested.wrong.of,
  };
  const text = [
    `${modelName(model)} graded the findings.`,
    ...(itself ? ["It also wrote them, so it graded itself. That can favour it."] : []),
  ];
  const onKnown =
    known?.of &&
    `It gave ${formatShare(known.count, known.of)} of the grades that were known before.`;
  if (sample.of)
    return {
      question,
      answer: `People agreed with ${formatNumber(sample.count)} of ${count(sample.of, "grade")}`,
      text: [...text, ...(onKnown ? [onKnown] : [])],
    };
  const open = sample.size ? ["Nobody has checked the grades of this evaluation by hand yet."] : [];
  return onKnown
    ? {
        question,
        answer: `It is right about ${formatShare(known.count, known.of)} of known grades`,
        text: [...text, ...open],
      }
    : {
        question,
        answer: "Not checked yet",
        tone: "warn",
        text: [...text, "It was not tried on findings whose grade is known.", ...open],
      };
}

/** All that was measured, each as a number by itself. */
function figuresIn({ result }: Data): Figure[] {
  const { score, bugs, clean, steady, seconds, sizes, reviews, unfinished } = result;
  return [
    ...(score
      ? [
          {
            label: "Score",
            value: `${Math.round(score.value)} of 100`,
            hint: `${Math.round(score.low)} to ${Math.round(score.high)} on others like these`,
            share: score.value / 100,
          },
        ]
      : []),
    ...(bugs.of ? [figureOf(MEASURES.bugs.label, bugs)] : []),
    ...(steady ? [figureOf("Found in every try", steady, "bugs found at all")] : []),
    {
      label: "False alarms",
      value: formatNumber(alarmsIn(result)),
      hint: `wrong findings in ${count(reviews, "review")}`,
    },
    ...(clean.of ? [figureOf("No false alarm where there is no bug", clean, "pull requests")] : []),
    {
      label: MEASURES.failed.label,
      value: failedOf(result),
      hint: `${formatNumber(unfinished)} of ${formatNumber(reviews)}`,
    },
    {
      label: "Tokens and time for a review",
      value: formatShort(tokensOf(result)),
      hint: `tokens, in ${formatDuration(1000 * seconds)}`,
    },
    ...(sizes.length
      ? [{ label: "How big a change it can handle", value: handledBy(result) }]
      : []),
  ];
}

const groupsTable = ({ groups }: Data["result"]): ReportTable => ({
  columns: [
    { label: "Kind" },
    { label: "Pull requests", number: true },
    { label: MEASURES.bugs.label, number: true },
    { label: MEASURES.falseAlarms.label, number: true },
    { label: MEASURES.failed.label, number: true },
    { label: MEASURES.tokens.label, number: true },
  ],
  rows: groups.map((one) => [
    CASE_GROUPS[one.group].label,
    formatNumber(one.cases),
    barOf(one.bugs),
    MEASURES.falseAlarms.format(10 * one.falseAlarms),
    failedOf(one),
    formatShort(tokensOf(one)),
  ]),
});

/** The gravest ones are on the first page. */
const MISSED = 3;
const missedTable = (missed: Json<ReportedBug>[]): ReportTable => ({
  columns: [
    { label: "Severity" },
    { label: "Bug" },
    { label: "Pull request" },
    { label: "Found in another evaluation" },
  ],
  rows: missed.map(({ bug, title, foundElsewhere }) => [
    SEVERITY_WORDS[bug.severity].label,
    bug.title.replace(/\.$/, ""),
    title,
    foundElsewhere ? "Yes" : "No",
  ]),
});

function failuresIn({ shortfalls, obstacles }: Data): ReportPart[] {
  if (!shortfalls.length && !obstacles.length)
    return [{ text: "None. Every review came to a result." }];
  return [
    ...(shortfalls.length
      ? [
          {
            text: "These came to no result because of the model. They count as if it had found nothing.",
          },
          {
            table: {
              columns: [{ label: "Why" }, { label: "Reviews", number: true }],
              rows: shortfalls.map((one) => [
                SHORTFALLS[one.reason].label,
                formatNumber(one.reviews),
              ]),
            },
          },
        ]
      : [{ text: "No review failed because of the model." }]),
    ...(obstacles.length
      ? [
          {
            text: "Something else kept these from a result. They say nothing about the model and do not count.",
          },
          {
            table: {
              columns: [{ label: "Why" }, { label: "Reviews", number: true }],
              rows: obstacles.map(({ reason, reviews }) => [
                OBSTACLES[reason].label,
                formatNumber(reviews),
              ]),
            },
          },
        ]
      : []),
  ];
}

function trustIn({ judge: { model, itself, tested, sample } }: Data): ReportPart[] {
  if (!model) return [{ text: "No finding has a grade yet." }];
  const shown = ({ count, of }: Share) => formatShare(count, of);
  return [
    textOf(
      `${modelName(model)} is the judge. It compares each finding with the known bugs, and does not know which model wrote it.`,
    ),
    {
      list: [
        tested
          ? `It was tried on ${count(tested.right.of + tested.wrong.of, "finding")} whose grade is known. It recognised ${shown(tested.right)} of the right ones and saw through ${shown(tested.wrong)} of the wrong ones.`
          : "It was not tried on findings whose grade is known. Trying it as a judge would show how often it is right.",
        !sample.size
          ? "There is no finding to check by hand."
          : sample.of
            ? `People checked ${formatNumber(sample.of)} of ${count(sample.size, "grade")} that were picked at random, and agreed with ${formatNumber(sample.count)} of them.`
            : "Nobody has checked its grades by hand yet.",
        ...(itself
          ? ["It also wrote these findings, so it graded itself. That can favour it."]
          : []),
      ],
    },
  ];
}

function peopleIn({ people }: Data): ReportPart[] {
  if (!people)
    return [
      {
        text: "No request with findings of auto review was merged in the last weeks, so there is nothing to say yet.",
      },
    ];
  const { weeks, tally, objections } = people;
  const { findings, requests, fixed, agreed, rejected, resolved, ignored } = tally;
  const why = objections
    .toSorted((a, b) => b.findings - a.findings)
    .map(({ objection, findings }) => `${OBJECTIONS[objection].toLowerCase()} (${findings})`);
  return [
    textOf(
      `In the last ${weeks} weeks, ${count(requests, "merged request")} had ${count(findings, "finding")} of auto review, from all its versions and models.`,
    ),
    {
      table: {
        columns: [{ label: "What people did" }, { label: "Findings", number: true }],
        rows: [
          ["Fixed the problem", shareOf({ count: fixed, of: findings })],
          ["Agreed, and did not fix it", shareOf({ count: agreed, of: findings })],
          ["Turned it down", shareOf({ count: rejected, of: findings })],
          ["Gave no answer", shareOf({ count: resolved + ignored, of: findings })],
        ],
      },
    },
    ...(why.length ? [textOf(`Why they turned one down: ${listOf(why)}.`)] : []),
  ];
}

const LARGER = "The same bugs in ever larger changes";

function coverageIn({ covered, larger, languages }: Data): ReportPart[] {
  return [
    {
      table: {
        columns: [
          { label: "Kind" },
          { label: "Pull requests", number: true },
          { label: "Planted bugs", number: true },
          { label: "Without a bug", number: true },
          { label: "What they are" },
        ],
        rows: [
          ...covered.map(({ group, ...rest }) => ({ ...CASE_GROUPS[group], ...rest })),
          ...(larger.cases
            ? [{ label: LARGER, text: "They only differ in size, and give no score.", ...larger }]
            : []),
        ].map(({ label, text, cases, of, bugs, clean }) => [
          label,
          cases === of ? formatNumber(cases) : `${formatNumber(cases)} of ${formatNumber(of)}`,
          cases ? formatNumber(bugs) : "–",
          cases ? formatNumber(clean) : "–",
          text,
        ]),
      },
    },
    ...(languages.length
      ? [textOf(`Languages: ${listOf([...new Set(languages.flatMap((one) => one.split(", ")))])}.`)]
      : []),
  ];
}

const limitsOf = ({ covered }: Data): ReportPart[] => {
  const left = covered.filter(({ cases }) => !cases).map(({ group }) => CASE_GROUPS[group].label);
  return [
    {
      list: [
        "The bugs were planted, or put back into code where they had been fixed. A good result here is no proof for your own code.",
        "It is about auto review alone. The chats have an evaluator of their own.",
        "It does not say whether people find the comments helpful.",
        ...(left.length
          ? [`This evaluation had none of these pull requests: ${listOf(left).toLowerCase()}.`]
          : []),
      ],
    },
  ];
};

const certaintyIn = ({ evaluation: { repeats }, result: { score } }: Data): ReportPart[] => [
  {
    list: [
      `It reviewed each pull request ${times(repeats)}. ${
        repeats > 1
          ? "What is shown is the average."
          : "A model does not say the same twice, so with one try each number can be off by some points."
      }`,
      ...(score
        ? [
            "The score goes from 0 to 100, for all planted bugs and no false alarm.",
            `On other pull requests like these, it would mostly lie between ${Math.round(score.low)} and ${Math.round(score.high)}.`,
          ]
        : []),
      "Whether another model or other instructions do better is a question for a comparison of two evaluations.",
    ],
  },
];

const briefOfJudge = ({ judge: { model, sample } }: Data) =>
  !model
    ? "No grades yet"
    : sample.of
      ? `People agreed with ${formatNumber(sample.count)} of ${count(sample.of, "grade")}`
      : "Nobody has checked its grades yet";

/** Whether this is what reviews real requests now. */
function useOf({ inUse, evaluation }: Data): string {
  if (!inUse) return "Auto review has not said yet what it uses now.";
  const { reviewer } = evaluation.instructions;
  if (contenderKey(inUse) !== contenderKey(evaluation))
    return `Real requests are reviewed by ${calledAlone(inUse)} now.`;
  if (!inUse.instructions || !reviewer.length) return "This model reviews real requests now.";
  return reviewer.length === 1 && reviewer[0] === inUse.instructions
    ? "Real requests are reviewed just like this now."
    : "This model reviews real requests now, with other instructions.";
}

/** What the report says, from the answers down to the settings. */
export function documentOf(report: Data, nameOf: NameOf): ReportDocument {
  const { evaluation, result, missed, covered, people, judge } = report;
  const it = calledAlone(evaluation);
  const failed = report.shortfalls.reduce((sum, { reviews }) => sum + reviews, 0);
  const without = report.obstacles.reduce((sum, { reviews }) => sum + reviews, 0);
  const bugs = covered.reduce((sum, { bugs }) => sum + bugs, report.larger.bugs);
  const sizes = result.sizes.length
    ? [
        {
          title: "How big a change it can handle",
          brief: handledBy(result),
          parts: [
            textOf("The same bugs each time, in a change that gets larger."),
            { table: sizesTable([{ label: it, result }]) },
          ],
        },
      ]
    : [];
  return {
    title: `Auto review with ${it}`,
    about: [
      `Evaluation “${titleOf(evaluation)}” of ${dayOf(evaluation.createdAt)}, with the ${versionOf(evaluation, nameOf)}.`,
      `${count(evaluation.cases, "pull request")} whose bugs are known${evaluation.repeats > 1 ? `, ${times(evaluation.repeats)} each` : ""}.`,
      useOf(report),
    ].join(" "),
    decisions: [qualityIn(report), gradesIn(report)],
    summary: [
      ...(result.reviews
        ? [
            { title: "The numbers", parts: [{ figures: figuresIn(report) }] },
            missed.length
              ? {
                  title: "The most serious bugs that it missed",
                  parts: [
                    textOf(
                      `It never found ${missed.length > MISSED ? `${count(missed.length, "bug")}. These are the gravest` : missed.length > 1 ? "these" : "this one"}.`,
                    ),
                    { table: missedTable(missed.slice(0, MISSED)) },
                  ],
                }
              : {
                  title: "Bugs that it missed",
                  parts: [
                    textOf(
                      result.bugs.of
                        ? "None. It found every planted bug at least once."
                        : "There was none to find.",
                    ),
                  ],
                },
          ]
        : sizes),
    ],
    details: [
      {
        title: "More results",
        sections: [
          ...(result.reviews
            ? [
                {
                  title: "By kind of pull request",
                  brief: weakestGroup(result),
                  parts: [{ table: groupsTable(result) }],
                },
                ...(result.bugs.of
                  ? [
                      {
                        title: "By type of bug",
                        brief: weakestKind(result),
                        parts: [{ table: bugsTable([{ label: MEASURES.bugs.label, result }]) }],
                      },
                    ]
                  : []),
              ]
            : []),
          ...(missed.length > MISSED
            ? [
                {
                  title: "All bugs that it missed",
                  brief: count(missed.length, "bug"),
                  parts: [{ table: missedTable(missed) }],
                },
              ]
            : []),
          ...timesSection([{ label: it, result }]),
          // Where there is nothing else to show, they are on the first page.
          ...(result.reviews ? sizes : []),
          {
            title: "Reviews that failed",
            brief: failed + without ? count(failed + without, "review") : "None",
            parts: failuresIn(report),
          },
        ],
      },
      {
        title: "Can these numbers be trusted?",
        sections: [
          {
            title: "Who graded the findings",
            brief: briefOfJudge(report),
            parts: trustIn(report),
            ...(judge.sample.size && {
              link: {
                label: "Check some of its grades",
                to: to.grading({ filter: "sample", evaluation: evaluation.id }),
              },
            }),
          },
          {
            title: "What can be chance",
            brief: `${evaluation.repeats === 1 ? "One try" : `${formatNumber(evaluation.repeats)} tries`} for each pull request`,
            parts: certaintyIn(report),
          },
          {
            title: "What was tested",
            brief: `${count(evaluation.cases, "pull request")} with ${count(bugs, "bug")}`,
            parts: coverageIn(report),
          },
          {
            title: "What this does not say",
            brief: "Test bugs are no proof for real code",
            parts: limitsOf(report),
          },
        ],
      },
      {
        title: "Background",
        sections: [
          {
            title: "How people take real findings",
            brief: people
              ? `${formatShare(people.tally.fixed, people.tally.findings)} of ${count(people.tally.findings, "finding")} fixed`
              : "Nothing to say yet",
            parts: peopleIn(report),
          },
          {
            title: "Settings",
            brief: "Models, judge and instructions",
            parts: [{ table: settingsTable([{ label: "This evaluation", evaluation }], nameOf) }],
          },
        ],
      },
    ],
  };
}

/** `auto-review-claude-opus-5-6-low-30-dec-2026` */
export const fileNameOf = ({ evaluation }: Pick<Data, "evaluation">, nameOf: NameOf) =>
  fileOf(...partsOf(evaluation, nameOf));

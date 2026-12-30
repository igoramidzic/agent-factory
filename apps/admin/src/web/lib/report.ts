/**
 * The report on an evaluation, in words. The page and the file that somebody downloads are made of
 * the same document, so that they never say different things.
 */

import type {
  Check,
  Choice,
  Contender,
  InstructionChange,
  InstructionsFor,
  Measure,
  ModelResult,
  Release,
  Report,
  Reported,
  ReportedBug,
  Share,
} from "@af/admin-api";
import type { Json } from "./api";
import { contenderKey, listOf, namesOf, titleOf, tokensOf } from "./evaluations";
import {
  count,
  formatDate,
  formatDuration,
  formatNumber,
  formatShare,
  formatShort,
} from "./format";
import type { NameOf } from "./instructions";
import { to } from "./links";
import {
  BUG_GROUPS,
  CASE_GROUPS,
  INSTRUCTION_KINDS,
  OBJECTIONS,
  OBSTACLES,
  SEVERITY_WORDS,
  SHORTFALLS,
  type Tone,
} from "./words";

type Data = Json<Report>;
type Result = Json<ModelResult>;

/** All texts can have names in backticks, as in Markdown. */
export type ReportCell = string | { text: string; tone: Tone };
export interface ReportTable {
  columns: { label: string; number?: boolean }[];
  rows: ReportCell[][];
}
export type ReportPart = { text: string } | { list: string[] } | { table: ReportTable };
export interface ReportSection {
  title: string;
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
  /** What the first page is made of, for whoever wants to know more. */
  details: ReportSection[];
}

const textOf = (...sentences: (string | false | null | undefined)[]): ReportPart => ({
  text: sentences.filter(Boolean).join(" "),
});
const code = (name: string) => `\`${name}\``;
const dayOf = (at: string) => formatDate(at, { year: "numeric" });
const TIMES = ["no times", "once", "twice", "three times", "four times", "five times"];
const times = (tries: number) => TIMES[tries] ?? `${tries} times`;

const percent = (value: number, digits = 0) => `${Number(value.toFixed(digits))}%`;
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

const SAME = 1e-9;
/** Two numbers that are not the same must not look as if they were. */
function valuesOf({ measure, current, next, target }: Check) {
  const { format, most } = MEASURES[measure];
  const values = [current, next, target].filter((value) => value !== null);
  const alike = values.some((a) =>
    values.some((b) => Math.abs(a - b) > SAME && format(a) === format(b)),
  );
  const said = (value: number | null) => (value === null ? "–" : format(value, alike ? 1 : 0));
  return {
    current: said(current),
    next: said(next),
    target: said(target),
    aim: target === null ? "–" : `${most} ${said(target)}`,
  };
}

/** A version of auto review here is what its reviewer is told, called by its day. */
export const versionOf = (
  { instructions: { reviewer } }: Pick<Json<Reported>, "instructions">,
  nameOf: NameOf,
) =>
  reviewer.length
    ? `instructions of ${listOf(reviewer.map(nameOf))}`
    : "instructions that are not known";
/** With its ID, which stays the same wherever somebody reads this. */
const exactly = (version: string, nameOf: NameOf) => {
  const name = nameOf(version);
  return name === version ? code(version) : `${name} ${code(version)}`;
};

const toldAlike = ({ next, current }: Pick<Data, "next" | "current">) => {
  const [mine, theirs] = [next.instructions.reviewer, current?.instructions.reviewer ?? []];
  return mine.length === 1 && theirs.length === 1 && mine[0] === theirs[0];
};

/** Which targets it misses, each in a sentence. */
function shortOf({ checks, lost }: Json<Release>, state: "missed" | "close"): string[] {
  const said: Record<Measure, (values: ReturnType<typeof valuesOf>) => string> = {
    bugs: ({ next, current }) =>
      `It finds fewer bugs: ${next}, and the current version ${current}.`,
    falseAlarms: ({ next, current }) =>
      `It raises more false alarms: ${next} in 10 reviews, and the current version ${current}.`,
    failed: ({ next, target }) =>
      `More of its reviews fail than should: ${next}, and the target is ${target}.`,
    tokens: ({ next, current, target }) =>
      `It uses more tokens: ${next} for a review, and the current version ${current}. The target is ${target}.`,
  };
  const never = lost.filter(({ sure }) => sure === (state === "missed"));
  const bugs = count(never.length, "serious bug");
  return [
    ...(never.length
      ? [
          state === "missed"
            ? `It never found ${bugs} that the current version finds every time.`
            : `It missed ${bugs} that the current version found.`,
        ]
      : []),
    ...checks
      .filter((check) => check.state === state)
      .map((check) => said[check.measure](valuesOf(check))),
  ];
}

const UNKNOWN: Record<NonNullable<Release["unknown"]>, string> = {
  running: "Not all reviews are there yet.",
  no_current:
    "There is no evaluation of the current version to compare it with. So this report can only say which model to use.",
  mixed:
    "The instructions of auto review changed while one of the two evaluations ran, so its reviews are not all of one version. Run it again.",
  no_model: "The two evaluations have no model in common.",
  judge:
    "The two were not graded alike: the judge was another one, or was told something else. Run both with the same judge.",
  gaps: "Too many reviews have no result, for reasons that say nothing about auto review. Let these run again first.",
  few: "The two evaluations have too few pull requests in common. It takes at least five.",
};

function releaseIn(report: Data, nameOf: NameOf): Decision {
  const { release, current, next } = report;
  const question = "Can this version be released?";
  if (release.verdict === "unknown")
    return {
      question,
      answer: "Cannot be said",
      tone: "quiet",
      text: [UNKNOWN[release.unknown!]],
    };
  const model = code(namesOf(next.models)(release.contender!));
  const on = `on ${count(release.cases, "pull request")} that both versions reviewed with ${model}`;
  const other = `the current version, the ${versionOf(current!, nameOf)}`;
  const same = toldAlike(report)
    ? ["Both evaluations ran with the same instructions, so they compare a version with itself."]
    : [];
  if (release.verdict === "ready")
    return {
      question,
      answer: "Ready",
      tone: "good",
      text: [`It reaches every target. It was compared with ${other}, ${on}.`, ...same],
    };
  if (release.verdict === "not_ready")
    return {
      question,
      answer: "Not ready",
      tone: "bad",
      text: [...shortOf(release, "missed"), `It was compared with ${other}, ${on}.`, ...same],
    };
  const tries = Math.min(next.repeats, current!.repeats);
  return {
    question,
    answer: "Too close to tell",
    tone: "warn",
    text: [
      ...shortOf(release, "close"),
      `This can be chance. It was compared with ${other}, ${on}.`,
      tries < 3
        ? `To find out, run both versions again with three tries for each pull request. Here ${tries === 1 ? "each got one try" : "one of them got two"}.`
        : "To find out, run both versions again with more tries or more pull requests.",
      ...same,
    ],
  };
}

const NO_CHOICE: Record<Choice["why"], string> = {
  running: "Not all reviews are there yet.",
  alone: "Only one model was tried, so there is none to compare it with.",
  few: "The models have too few pull requests in common. It takes at least five.",
  mixed:
    "The instructions of auto review changed while this ran, so not all models were told the same. Run it again.",
  best: "",
  frugal: "",
};

function choiceIn({ choice, results, next }: Data): Decision {
  const question = "Which model should review?";
  const { verdict, why, model, inUse, level } = choice;
  if (verdict === "unknown" || !model)
    return { question, answer: "Cannot be said", tone: "quiet", text: [NO_CHOICE[why]] };
  const name = namesOf([...next.models, ...(inUse ? [inUse] : [])]);
  const isIn = (all: Contender[], one: Contender) =>
    all.some((other) => contenderKey(other) === contenderKey(one));
  const usedBy = (one: Contender) =>
    tokensOf(results.find((result) => contenderKey(result) === contenderKey(one))!);
  const others = level.filter((one) => contenderKey(one) !== contenderKey(model));
  const text = [
    why === "best"
      ? `It reviews clearly better than ${results.length > 2 ? "all others that were tried" : "the other one"}.`
      : `Nothing tells it apart from ${listOf(others.map((one) => code(name(one))))} in how well it reviews.`,
  ];
  if (verdict === "keep") {
    if (why === "frugal") text.push("No other model as good as this uses much fewer tokens.");
    return { question, answer: `Keep ${code(name(model))}`, text };
  }
  if (why === "frugal") {
    const most = others.reduce((a, b) => (usedBy(a) > usedBy(b) ? a : b));
    const saved = percent(100 * (1 - usedBy(model) / usedBy(most)));
    text.push(`It uses ${saved} fewer tokens than ${code(name(most))}.`);
  }
  if (verdict === "switch") {
    if (inUse && !isIn(level, inUse))
      text.push(`${code(name(inUse))}, which is in use now, does worse.`);
    return { question, answer: `Switch to ${code(name(model))}`, text };
  }
  text.push(
    inUse
      ? `${code(name(inUse))} is in use now and was not tried, so nobody knows what the switch would change.`
      : "Auto review has not said which model it uses now.",
  );
  return { question, answer: `Use ${code(name(model))}`, text };
}

const RESULTS: Record<NonNullable<Check["state"]>, ReportCell> = {
  met: { text: "Reached", tone: "good" },
  close: { text: "Too close to tell", tone: "warn" },
  missed: { text: "Missed", tone: "bad" },
};

/** The new version beside the current one, and what it has to reach. */
const versionsTable = (checks: Json<Check>[]): ReportTable => ({
  columns: [
    { label: "" },
    { label: "Current version", number: true },
    { label: "New version", number: true },
    { label: "Target", number: true },
    { label: "Result" },
  ],
  rows: checks.map((check) => {
    const { current, next, aim } = valuesOf(check);
    return [
      MEASURES[check.measure].label,
      current,
      next,
      aim,
      check.state ? RESULTS[check.state] : "No target",
    ];
  }),
});

const shareOf = ({ count, of }: Share) =>
  of ? `${percent((100 * count) / of)} (${formatNumber(count)} of ${formatNumber(of)})` : "–";
const failedOf = ({ unfinished, reviews }: Pick<Result, "unfinished" | "reviews">) =>
  reviews ? MEASURES.failed.format((100 * unfinished) / reviews) : "–";

function modelsTable(results: Result[], { short }: { short: boolean }): ReportTable {
  const name = namesOf(results);
  return {
    columns: [
      { label: "Model" },
      ...(short ? [] : [{ label: "Score", number: true }]),
      { label: MEASURES.bugs.label, number: true },
      { label: MEASURES.falseAlarms.label, number: true },
      { label: MEASURES.failed.label, number: true },
      { label: MEASURES.tokens.label, number: true },
      ...(short ? [] : [{ label: "Time for a review", number: true }]),
    ],
    rows: results.map((result) => {
      const { score, bugs, falseAlarms, reviews, seconds } = result;
      const [value, low, high] = score ? [score.value, score.low, score.high].map(Math.round) : [];
      return [
        code(name(result)),
        ...(short ? [] : [score ? `${value} (${low} to ${high})` : "–"]),
        shareOf(bugs),
        reviews ? MEASURES.falseAlarms.format(10 * falseAlarms) : "–",
        failedOf(result),
        reviews ? formatShort(tokensOf(result)) : "–",
        ...(short ? [] : [reviews ? formatDuration(1000 * seconds) : "–"]),
      ];
    }),
  };
}

/** What a version made of something, with what the current one made of it. */
const beside = (now: string, before: string | undefined) =>
  before === undefined || before === now ? now : `${now}, was ${before}`;

function groupsTable(mine: Result, before: Result | undefined): ReportTable {
  return {
    columns: [
      { label: "Kind" },
      { label: "Pull requests", number: true },
      { label: MEASURES.bugs.label, number: true },
      { label: MEASURES.falseAlarms.label, number: true },
      { label: MEASURES.failed.label, number: true },
      { label: MEASURES.tokens.label, number: true },
    ],
    rows: mine.groups.map((now) => {
      const was = before?.groups.find(({ group }) => group === now.group);
      const both = (say: (result: Result["groups"][number]) => string) =>
        beside(say(now), was && say(was));
      return [
        CASE_GROUPS[now.group].label,
        formatNumber(now.cases),
        both(({ bugs }) => (bugs.of ? percent((100 * bugs.count) / bugs.of) : "–")),
        both(({ falseAlarms }) => MEASURES.falseAlarms.format(10 * falseAlarms)),
        both(failedOf),
        both((result) => formatShort(tokensOf(result))),
      ];
    }),
  };
}

function bugsTable(mine: Result, before: Result | undefined): ReportTable {
  const rows = (["severity", "reach", "kind"] as const).flatMap((group) => {
    const { title, names } = BUG_GROUPS[group];
    const sharesIn = (result: Result): Record<string, Share> => result[group];
    return Object.entries<string>(names)
      .filter(([name]) => sharesIn(mine)[name]!.of)
      .map(([name, label], index) => {
        const was = before && sharesIn(before)[name]!;
        return [
          index ? "" : title,
          label,
          ...(before ? [was?.of ? shareOf(was) : "–"] : []),
          shareOf(sharesIn(mine)[name]!),
        ];
      });
  });
  return {
    columns: [
      { label: "" },
      { label: "Type" },
      ...(before ? [{ label: "Current version", number: true }] : []),
      { label: before ? "New version" : MEASURES.bugs.label, number: true },
    ],
    rows,
  };
}

/** The gravest ones are on the first page. */
const MISSED = 3;
const missedBug = ({ bug, title, foundByOthers }: Json<ReportedBug>, pair: boolean) =>
  [
    `${SEVERITY_WORDS[bug.severity].label}: ${bug.title.replace(/\.$/, "")}.`,
    `It is in “${title}”.`,
    foundByOthers && (pair ? "Another review found it." : "Another model found it."),
  ]
    .filter(Boolean)
    .join(" ");

const LISTED: Record<InstructionChange["change"], string> = {
  added: "New",
  removed: "Gone",
  changed: "Changed",
};
const changeLine = ({ change, kind, name, lines: { added, removed } }: InstructionChange) =>
  kind === "limit"
    ? `${LISTED[change]}: how much the model gets.`
    : `${LISTED[change]}: ${INSTRUCTION_KINDS[kind].toLowerCase()} “${name}”${
        change === "changed"
          ? `, ${count(added, "line")} added and ${formatNumber(removed)} removed`
          : ""
      }.`;

function changesIn({ changes, next, current }: Data, nameOf: NameOf): ReportPart[] {
  const parts = (["reviewer", "judge"] as const).flatMap((whom): ReportPart[] => {
    const all = changes![whom];
    const [was, now] = [current!, next].map(({ instructions }) => instructions[whom].at(-1));
    const who: Record<InstructionsFor, string> = { reviewer: "reviewer", judge: "judge" };
    if (was === now) return [{ text: `The ${who[whom]} was told the same in both evaluations.` }];
    const [from, to] = [was, now].map((version) =>
      version ? `those of ${exactly(version, nameOf)}` : "some that are not known",
    );
    const text = `The instructions of the ${who[whom]} changed, from ${from} to ${to}.`;
    return all
      ? [{ text }, { list: all.map(changeLine) }]
      : [
          textOf(
            text,
            "The text of one of them was not kept, so this cannot say what is different.",
          ),
        ];
  });
  return parts;
}

function failuresIn({ shortfalls, obstacles, next }: Data): ReportPart[] {
  const name = namesOf(next.models);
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
              columns: [{ label: "Model" }, { label: "Why" }, { label: "Reviews", number: true }],
              rows: shortfalls.map((one) => [
                code(name(one)),
                SHORTFALLS[one.reason].label,
                formatNumber(one.reviews),
              ]),
            },
          },
        ]
      : [{ text: "No review failed because of a model." }]),
    ...(obstacles.length
      ? [
          {
            text: "Something else kept these from a result. They say nothing about the models and do not count.",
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

function trustIn({ judge: { model, contestant, tested, sample } }: Data): ReportPart[] {
  if (!model) return [{ text: "No finding has a grade yet." }];
  const shown = ({ count, of }: Share) => formatShare(count, of);
  return [
    textOf(
      `Another model, ${code(model)}, is the judge. It compares each finding with the bugs that are known to be in the change, and does not know which model wrote it.`,
    ),
    {
      list: [
        tested
          ? `It was tried on ${count(tested.right.of + tested.wrong.of, "finding")} whose grade is known. It recognised ${shown(tested.right)} of the right ones and saw through ${shown(tested.wrong)} of the wrong ones.`
          : "It was not tried on findings whose grade is known, so nobody can say how often it is right. An evaluation of judges would show that.",
        !sample.size
          ? "There is no finding to check by hand."
          : sample.of
            ? `People checked ${formatNumber(sample.of)} of ${count(sample.size, "grade")} that were picked at random, and agreed with ${formatNumber(sample.count)} of them.`
            : `Nobody has checked its grades by hand yet. ${count(sample.size, "of them was", "of them were")} picked at random for this.`,
        ...(contestant
          ? [
              "It is also one of the models that were compared, so it graded its own findings among the others. That can favour it.",
            ]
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

function coverageIn({ covered, languages }: Data): ReportPart[] {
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
        rows: covered.map(({ group, cases, of, bugs, clean }) => [
          CASE_GROUPS[group].label,
          cases === of ? formatNumber(cases) : `${formatNumber(cases)} of ${formatNumber(of)}`,
          cases ? formatNumber(bugs) : "–",
          cases ? formatNumber(clean) : "–",
          CASE_GROUPS[group].text,
        ]),
      },
    },
    ...(languages.length ? [textOf(`Languages: ${listOf(languages)}.`)] : []),
  ];
}

const limitsOf = ({ covered }: Data): ReportPart[] => {
  const left = covered.filter(({ cases }) => !cases).map(({ group }) => CASE_GROUPS[group].label);
  return [
    {
      list: [
        "The bugs were planted, or put back into code where they had been fixed. A good result here is no proof for your own code.",
        "It is about auto review alone. The chats have tests of their own.",
        "It does not say whether people find the comments helpful. What they do with real ones is in this report as well, for all versions together.",
        ...(left.length
          ? [`This evaluation had none of these pull requests: ${listOf(left).toLowerCase()}.`]
          : []),
      ],
    },
  ];
};

function certaintyIn({ next, release, results }: Data): ReportPart[] {
  const chances = release.checks.flatMap(({ measure, chance }) => {
    if (chance === null || measure === "failed") return [];
    const said = MEASURES[measure].format(chance, chance < 1 ? 1 : 0);
    // Where nothing varied, there is nothing to warn of.
    return parseFloat(said) ? [[measure, said] as const] : [];
  });
  const said: Record<Exclude<Measure, "failed">, (chance: string) => string> = {
    bugs: (chance) => `${chance.replace("%", "")} points in the bugs found`,
    falseAlarms: (chance) => `${chance} false alarms in 10 reviews`,
    tokens: (chance) => `${chance} tokens for a review`,
  };
  return [
    {
      list: [
        `Each model reviewed each pull request ${times(next.repeats)}. ${
          next.repeats > 1
            ? "What is shown is the average."
            : "A model does not say the same twice, so one try only shows large differences."
        }`,
        ...(release.verdict !== "unknown" && chances.length
          ? [
              `Between the two versions, differences of up to ${listOf(
                chances.map(([measure, chance]) => said[measure](chance)),
              )} can be chance.`,
            ]
          : []),
        ...(results.some(({ score }) => score)
          ? [
              "The score goes from 0 to 100, for all planted bugs and no false alarm. The range behind it is where the score would lie on other pull requests of this kind, 19 times out of 20.",
            ]
          : []),
      ],
    },
  ];
}

function settingsIn({ next, current }: Data, nameOf: NameOf): ReportTable {
  const both = current ? [current, next] : [next];
  const row = (label: string, say: (one: Json<Reported>) => string) => [label, ...both.map(say)];
  const told = (whom: InstructionsFor) => (one: Json<Reported>) =>
    one.instructions[whom].map((version) => exactly(version, nameOf)).join(", ") || "–";
  return {
    columns: [
      { label: "" },
      ...(current ? [{ label: "Current version" }] : []),
      { label: current ? "New version" : "This version" },
    ],
    rows: [
      row("Evaluation", titleOf),
      row("Instructions of the reviewer", told("reviewer")),
      row("Instructions of the judge", told("judge")),
      row("Models", ({ models }) =>
        models
          .map(({ model, effort }) => `${code(model)}${effort ? ` with ${effort} effort` : ""}`)
          .join(", "),
      ),
      row("Judge", ({ judge }) => (judge ? code(judge) : "–")),
      row("Pull requests", ({ cases }) => formatNumber(cases)),
      row("Tries for each", ({ repeats }) => formatNumber(repeats)),
      row("Tokens used", ({ used }) => formatShort(used)),
      row("Started", ({ createdAt }) => dayOf(createdAt)),
      row("Last result", ({ lastAt }) => (lastAt ? dayOf(lastAt) : "–")),
    ],
  };
}

/** What the report says, from the decisions down to the settings. */
export function documentOf(report: Data, nameOf: NameOf): ReportDocument {
  const { next, current, results, pair, subject, missed, release } = report;
  const mine =
    pair?.next ??
    results.find((result) => !!subject && contenderKey(result) === contenderKey(subject));
  const before = pair?.current;
  const it = subject && code(namesOf(next.models)(subject));
  const about = `Reviews with ${it}${before ? `, on the ${count(release.cases, "pull request")} that both versions have reviewed` : ""}.`;
  const bugs = missed.map((bug) => missedBug(bug, !!pair));
  const reviewed = results.filter(({ reviews }) => reviews);
  return {
    title: `Auto review report: ${versionOf(next, nameOf)}`,
    about: [
      `Evaluation “${titleOf(next)}” of ${dayOf(next.createdAt)}.`,
      `${count(next.models.length, "model")} reviewed ${count(next.cases, "pull request")} in which the bugs are known${next.repeats > 1 ? `, ${times(next.repeats)} each` : ""}.`,
      "They are tests, and no proof for real code.",
    ].join(" "),
    decisions: [releaseIn(report, nameOf), choiceIn(report)],
    summary: [
      ...(pair
        ? [
            {
              title: "The two versions",
              parts: [textOf(about), { table: versionsTable(release.checks) }],
            },
          ]
        : reviewed.length
          ? [{ title: "The models", parts: [{ table: modelsTable(reviewed, { short: true }) }] }]
          : []),
      ...(mine?.reviews && it
        ? [
            {
              title: bugs.length ? "The most serious bugs that it missed" : "Bugs that it missed",
              parts: bugs.length
                ? [
                    textOf(
                      `${it} found ${bugs.length > MISSED ? `${count(bugs.length, "bug")} in none of its tries. These are the gravest` : `${bugs.length > 1 ? "these" : "this one"} in none of its tries`}.`,
                    ),
                    { list: bugs.slice(0, MISSED) },
                  ]
                : [textOf(`${it} found every planted bug at least once.`)],
            },
          ]
        : []),
    ],
    details: [
      ...(reviewed.length
        ? [
            {
              title: "How the models compare",
              parts: [{ table: modelsTable(reviewed, { short: false }) }],
            },
          ]
        : []),
      ...(mine?.reviews
        ? [
            {
              title: "By kind of pull request",
              parts: [textOf(about), { table: groupsTable(mine, before) }],
            },
            ...(mine.bugs.of
              ? [
                  {
                    title: "By type of bug",
                    parts: [textOf(about), { table: bugsTable(mine, before) }],
                  },
                ]
              : []),
          ]
        : []),
      ...(bugs.length > MISSED
        ? [
            {
              title: "All bugs that it missed",
              parts: [textOf(`${it} found these in none of its tries.`), { list: bugs }],
            },
          ]
        : []),
      ...(current && report.changes
        ? [{ title: "What changed in the instructions", parts: changesIn(report, nameOf) }]
        : []),
      { title: "Reviews that failed", parts: failuresIn(report) },
      {
        title: "How far the grades can be trusted",
        parts: trustIn(report),
        ...(report.judge.sample.size && {
          link: {
            label: "Check some of its grades",
            to: to.grading({ filter: "sample", evaluation: next.id }),
          },
        }),
      },
      { title: "How people take real findings", parts: peopleIn(report) },
      { title: "What was tested", parts: coverageIn(report) },
      { title: "What this does not say", parts: limitsOf(report) },
      { title: "How sure this is", parts: certaintyIn(report) },
      { title: "Settings", parts: [{ table: settingsIn(report, nameOf) }] },
    ],
  };
}

/** A name that somebody typed must not turn into a tag, or end a cell. */
const plainly = (text: string) => text.replaceAll("<", "&lt;").replaceAll("\n", " ");
const cellText = (cell: ReportCell) =>
  plainly(typeof cell === "string" ? cell : cell.text).replaceAll("|", "\\|");

function markdownPart(part: ReportPart): string {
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
      "## Details",
      ...details.map((one) => section(one, "###")),
    ].join("\n\n") + "\n"
  );
}

/** `auto-review-30-dec-2026`, after the day of the instructions that it is about. */
export function fileNameOf({ next }: Pick<Data, "next">, nameOf: NameOf): string {
  const days = listOf(next.instructions.reviewer.map(nameOf))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `auto-review-${days || "report"}`;
}

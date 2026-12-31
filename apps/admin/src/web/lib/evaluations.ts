/** What the pages say of evaluations: names, what came out in a sentence, and what a new one takes. */

import type {
  Contender,
  Difference,
  EvaluationRow,
  Misjudged,
  ModelResult,
  PastScore,
  Setup,
  Standing,
  TimeResult,
  Tokens,
  TrialStatus,
  Usual,
} from "@af/admin-api";
import { modelName, modelNames } from "@af/core/model-name";
import type { Json } from "./api";
import { count, formatNumber } from "./format";

type Result = Json<ModelResult>;

/** The rows with the same key, in the order in which each came first. */
export function grouped<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

export const contenderKey = ({ model, effort }: Contender) => `${model} ${effort ?? ""}`;

/** `anthropic:claude-opus-5-6` without who serves it. */
export const shortName = (model: string) => model.slice(model.indexOf(":") + 1);
/** Whose model it is: what its full name has before the short one. */
export const providerOf = (model: string) =>
  model.slice(0, -shortName(model).length).replace(/:$/, "");

const and = new Intl.ListFormat("en-GB");
export const listOf = (names: string[]) => and.format(names);

/**
 * How to call each of these models. How much one thinks is said only where that is all that tells it
 * from another.
 */
export function namesOf(contenders: Contender[]): (contender: Contender) => string {
  const names = modelNames(contenders.map(({ model }) => model));
  const several = ({ model, effort }: Contender) =>
    contenders.some((one) => one.model === model && one.effort !== effort);
  return (contender) => {
    const { model, effort } = contender;
    const name = names.get(model) ?? modelName(model);
    return effort && several(contender) ? `${name} (${effort})` : name;
  };
}

/** One model that stands by itself. There is no other one to tell how much it thinks from. */
export const calledAlone = ({ model, effort }: Contender): string =>
  effort ? `${modelName(model)} (${effort})` : modelName(model);

/** An evaluation without a name of its own is called after its model. */
export const titleOf = ({ name, ...contender }: Contender & { name: string }): string =>
  name || calledAlone(contender);

/** What it takes in: "Claude Opus 5.6 (low), 30 pull requests, 2 tries each". */
export const sizeOf = ({
  name,
  cases,
  repeats,
  ...contender
}: Contender & { name: string; cases: number; repeats: number }): string =>
  [
    // Else it is called like this already.
    ...(name ? [calledAlone(contender)] : []),
    count(cases, "pull request"),
    ...(repeats > 1 ? [`${repeats} tries each`] : []),
  ].join(", ");

/**
 * How a judge can be wrong. `missed`: it called a real bug a false alarm. `believed`: it took a false
 * alarm for right. `mixed`: it saw that a finding is right, and not which bug it reports.
 */
export type Mistake = "missed" | "believed" | "mixed" | "unsure";
export const mistakeOf = ({ bug, verdict }: Pick<Misjudged, "bug" | "verdict">): Mistake =>
  verdict === "unclear" ? "unsure" : !bug ? "believed" : verdict === "false" ? "missed" : "mixed";

/** What was read and what was written. */
export const allOf = ({ input, output }: Tokens) => input + output;
/** What a model read and wrote for one review. */
export const tokensOf = ({ tokens }: Pick<Result, "tokens">) => allOf(tokens);

/** How many trials are over, and how many there are. */
export function countsOf({ done, failed, running, waiting }: Record<TrialStatus, number>) {
  const over = done + failed;
  return { over, all: over + running + waiting };
}

/** Evaluations run one after the other. This one waits for its turn. */
export const isQueued = ({
  state,
  stopped,
  trials,
}: Pick<Json<EvaluationRow>, "state" | "stopped" | "trials">) =>
  state === "running" && !stopped && !trials.running && trials.waiting > 0;

/** "13 points", for a difference that is there. */
const points = (by: number) => (by < 0.5 ? "less than a point" : count(Math.round(by), "point"));
/** Better than the one with the highest score, on what both have. The others had other requests. */
const isAhead = ({ behind }: Result) => !!behind && !behind.tied && behind.by < 0;
const SHARED = "on the pull requests that both have reviewed";

/** How the model that reviews real requests stands among those that were tried. */
export function standingOf({ inUse, results }: Pick<Json<Standing>, "inUse" | "results">): string {
  if (!inUse) return "Auto review has not said yet which model reviews real requests.";
  const name = namesOf([...results, inUse]);
  const it = `${name(inUse)} reviews real requests`;
  const mine = results.find((result) => contenderKey(result) === contenderKey(inUse));
  if (!mine?.score) return `${it}. It was not tried yet, so nothing can be compared with it.`;
  if (mine.partly)
    return `${it}. It was only tried on ${count(mine.cases, "pull request")}, so its score says less than that of the others.`;
  const [best, ...others] = results.filter(({ partly }) => !partly);
  const [second] = others;
  if (mine === best) {
    const ahead = others.find(isAhead);
    if (ahead) return `${it}. It has the highest score, but ${name(ahead)} does better ${SHARED}.`;
    const other = `No other one ${results.some(({ partly }) => partly) ? "with as many pull requests" : "that was tried"}`;
    return second?.behind && !second.behind.tied
      ? `${it}. ${other} comes close to it.`
      : `${it}. ${other} has a higher score.`;
  }
  if (!mine.behind) return `${it}. There are too few pull requests to compare it with the others.`;
  if (isAhead(mine))
    return `${it}. ${name(best!)} scores higher, but ${name(inUse)} does better ${SHARED}.`;
  return mine.behind.tied
    ? `${it}. ${name(best!)} scores higher, but too little to tell them apart.`
    : `${it}. ${name(best!)} is ${points(mine.behind.by)} ahead of it.`;
}

type Handled = NonNullable<Result["handles"]>;
/** `4,000 lines`. No more digits than the sizes that were tried can tell. */
const linesOf = ({ lines }: Handled) => `${formatNumber(Number(lines.toPrecision(2)))} lines`;

/** Up to which size of a change a model goes on finding its bugs. */
export function handledBy({ sizes, handles }: Pick<Result, "sizes" | "handles">): string {
  const [first] = sizes;
  if (handles?.all) return `At least ${linesOf(handles)}. Nothing bigger was tried.`;
  if (handles)
    return handles.lines === first!.lines
      ? `It finds less in anything bigger than ${linesOf(handles)}.`
      : `Up to about ${linesOf(handles)}`;
  if (!first || first.step) return "Not known yet: it was not tried on the smallest one.";
  return sizes.length > 1
    ? "It finds too little in the smallest one to tell."
    : "Not known yet: it was only tried on the smallest one.";
}
/** The same in a list: `up to 1,200 lines`. */
export const handledIn = (handles: Handled) =>
  handles.all ? `${linesOf(handles)} or more` : `up to ${linesOf(handles)}`;

/** The sizes of changes that a time is told for: `under 100 lines`, `100 to 499 lines`. */
export const linesIn = ({ from, to }: Pick<TimeResult, "from" | "to">) =>
  to === null
    ? `${formatNumber(from)} lines or more`
    : from
      ? `${formatNumber(from)} to ${formatNumber(to)} lines`
      : `under ${formatNumber(to + 1)} lines`;

/** Every size of a change that any of them has a time for, the smallest first. */
export const timedIn = (results: Pick<Result, "times">[]) =>
  [
    ...new Map(
      results.flatMap(({ times = [] }) => times.map(({ from, to }) => [from, { from, to }])),
    ).values(),
  ].sort((a, b) => a.from - b.from);

type Past = Json<PastScore>;

/** Scores of a model that follow each other, cut where one cannot be compared with the one before. */
export const runsOf = (past: Past[]): Past[][] =>
  past.reduce<Past[][]>((runs, score) => {
    const last = runs.at(-1);
    if (last && !score.differs.length) last.push(score);
    else runs.push([score]);
    return runs;
  }, []);

const DIFFERENT: Record<Difference, string> = {
  cases: "other pull requests",
  reviewer: "other instructions for the reviewer",
  judge: "another way of grading",
};
/** Why a score cannot be compared with the one before: "other pull requests and another way of grading". */
export const differenceOf = ({ differs }: Pick<Past, "differs">) =>
  listOf(differs.map((what) => DIFFERENT[what]));

type Test = Json<Setup>["cases"][number];
/** Of each kind so many. They take about a tenth of the tokens that all of them do. */
const QUICK: Record<Test["group"], number> = {
  standard: 10,
  large: 2,
  infrastructure: 4,
  repository: 2,
};
/** One in four has no bug, as among all of them. */
const CLEAN = 0.25;

/** Pull requests for a first impression. They are the same ones each time, so that it can be compared. */
export function quickOf(cases: Test[]): Test[] {
  /** They are taken from all over the list, which goes by codebase. */
  const some = (tests: Test[], most: number) => {
    const wanted = Math.min(most, tests.length);
    return Array.from(
      { length: wanted },
      (_, index) => tests[Math.floor(((index + 0.5) * tests.length) / wanted)]!,
    );
  };
  const chosen = Object.entries(QUICK).flatMap(([name, most]) => {
    const mine = cases.filter(({ group, size }) => group === name && size === null);
    const clean = some(
      mine.filter(({ bugs }) => !bugs),
      Math.round(most * CLEAN),
    );
    return [
      ...some(
        mine.filter(({ bugs }) => bugs),
        most - clean.length,
      ),
      ...clean,
    ];
  });
  return cases.filter((test) => chosen.includes(test));
}

export interface Estimate {
  /** Of the model, and of the judge that grades it. */
  tokens: Tokens;
  judgeTokens: Tokens;
  milliseconds: number;
  /** Trials about which nothing is known, because nobody has tried their pull request. */
  unknown: number;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** So many times their mean. */
function scaled(all: Tokens[], times: number): Tokens {
  const part = (name: keyof Tokens) =>
    all.length ? mean(all.map((tokens) => tokens[name])) * times : 0;
  return { input: part("input"), cached: part("cached"), output: part("output") };
}

/**
 * What an evaluation will take, from what earlier trials took. Where a model was not tried on a pull
 * request, others were: it takes as much as they did, times what it takes more than they do elsewhere.
 */
export function estimate(
  usual: Json<Usual>[],
  {
    contender,
    cases,
    repeats,
    atOnce,
  }: { contender: Contender; cases: string[]; repeats: number; atOnce: number },
): Estimate {
  const judging = !contender.effort;
  const known = grouped(
    usual.filter(({ effort }) => !effort === judging),
    ({ caseId }) => caseId,
  );
  const mine = (rows: Json<Usual>[] = []) =>
    rows.find((row) => contenderKey(row) === contenderKey(contender));
  /** How much more it takes than all of them do, where it was tried. */
  const more = (part: (row: Json<Usual>) => number) => {
    const factors = [...known.values()].flatMap((rows) => {
      const own = mine(rows);
      const all = mean(rows.map(part));
      return own && all ? [part(own) / all] : [];
    });
    return factors.length ? mean(factors) : 1;
  };
  const read = more(({ tokens }) => allOf(tokens));
  const graded = more(({ judgeTokens }) => allOf(judgeTokens));
  const took = more(({ seconds }) => seconds);
  const trials = cases.map((id) => {
    const rows = known.get(id);
    return (
      mine(rows) ??
      (rows && {
        tokens: scaled(
          rows.map(({ tokens }) => tokens),
          read,
        ),
        judgeTokens: scaled(
          rows.map(({ judgeTokens }) => judgeTokens),
          graded,
        ),
        seconds: mean(rows.map(({ seconds }) => seconds)) * took,
      })
    );
  });
  const sure = trials.filter((trial) => trial !== undefined);
  const seconds = repeats * sure.reduce((sum, trial) => sum + trial.seconds, 0);
  const longest = Math.max(0, ...sure.map(({ seconds }) => seconds));
  return {
    tokens: scaled(
      sure.map(({ tokens }) => tokens),
      repeats * sure.length,
    ),
    judgeTokens: scaled(
      sure.map(({ judgeTokens }) => judgeTokens),
      repeats * sure.length,
    ),
    milliseconds: 1000 * Math.max(longest, seconds / Math.max(1, atOnce)),
    unknown: repeats * (trials.length - sure.length),
  };
}

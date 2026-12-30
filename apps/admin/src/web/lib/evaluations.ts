/** What the pages say of evaluations: names, what came out in a sentence, and what a new one takes. */

import type {
  Contender,
  Difference,
  EvaluationDetail,
  EvaluationRow,
  ModelResult,
  PastScore,
  Setup,
  Standing,
  TrialStatus,
  Usual,
} from "@af/admin-api";
import type { Json } from "./api";
import { count, formatNumber, formatShare } from "./format";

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

const and = new Intl.ListFormat("en-GB");
export const listOf = (names: string[]) => and.format(names);

/**
 * How to call each of these models. Who serves one is named only where two would have the same name,
 * and how much it thinks only where that is all that tells it from another.
 */
export function namesOf(contenders: Contender[]): (contender: Contender) => string {
  const shared = (model: string) =>
    contenders.some((one) => one.model !== model && shortName(one.model) === shortName(model));
  const several = ({ model, effort }: Contender) =>
    contenders.some((one) => one.model === model && one.effort !== effort);
  return (contender) => {
    const { model, effort } = contender;
    const name = shared(model) ? model : shortName(model);
    return effort && several(contender) ? `${name} (${effort})` : name;
  };
}

/** An evaluation without a name of its own is called after its models. */
export function titleOf({
  name,
  kind,
  models,
}: Pick<EvaluationRow, "name" | "kind"> & { models: Contender[] }): string {
  if (name) return name;
  const names = models.map(namesOf(models));
  const title = names.length > 3 ? count(names.length, "model") : listOf(names);
  return kind === "judges" ? `Judges: ${title}` : title;
}

/** What it takes in: "3 models, 30 pull requests, 2 tries each". */
export const sizeOf = ({
  models,
  cases,
  repeats,
}: {
  models: unknown[];
  cases: number;
  repeats: number;
}): string =>
  [
    count(models.length, "model"),
    count(cases, "pull request"),
    ...(repeats > 1 ? [`${repeats} tries each`] : []),
  ].join(", ");

export const modelsOf = ({ results, judges }: Json<EvaluationDetail>): Contender[] =>
  results.length ? results : judges.map(({ model }) => ({ model, effort: null }));

/** What a model read and wrote for one review. */
export const tokensOf = ({ tokens }: Pick<Result, "tokens">) => tokens.input + tokens.output;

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

/** So much less is worth a word. */
const WORTH = 0.1;

/** "13 points", for a difference that is there. */
const points = (by: number) => (by < 0.5 ? "less than a point" : count(Math.round(by), "point"));
/** Better than the one with the highest score, on what both have. The others had other requests. */
const isAhead = ({ behind }: Result) => !!behind && !behind.tied && behind.by < 0;
const SHARED = "on the pull requests that both have reviewed";

/** What can be said where no pull request has a bug. */
function onClean(results: Result[]): string | null {
  const reviewed = results.filter(({ reviews, unfinished }) => reviews > unfinished);
  if (!reviewed.length || reviewed.some(({ bugs }) => bugs.of)) return null;
  const least = Math.min(...reviewed.map(({ falseAlarms }) => falseAlarms));
  const careful = reviewed.filter(({ falseAlarms }) => falseAlarms === least);
  return `None of the reviewed pull requests has a planted bug, so there is no score. ${listOf(careful.map(namesOf(results)))} raised ${least ? "the fewest" : "no"} false alarms.`;
}

/** What came out, and no more than the numbers can carry. Null: no review has ended yet. */
export function conclusionOf(results: Result[]): string | null {
  const scored = results.filter(({ score }) => score);
  const [best, ...others] = scored;
  if (!best) return onClean(results);
  const name = namesOf(results);
  if (!others.length)
    return `${name(best)} scores ${Math.round(best.score!.value)} of 100. It found ${best.bugs.count} of ${count(best.bugs.of, "bug")}.`;
  if (others.some(({ behind }) => !behind))
    return "These are too few pull requests to say which model is better. It takes at least five that every one of them has reviewed.";
  const ahead = others.find(isAhead);
  if (ahead)
    return `${name(best)} scores highest, but ${name(ahead)} does better ${SHARED}. The scores are not about the same ones, so they do not say which model is better.`;
  const close = others.filter(({ behind }) => behind!.tied);
  if (!close.length)
    return `${name(best)} reviews best. It is ${points(others[0]!.behind!.by)} ahead of ${name(others[0]!)}.`;
  const [frugal] = [best, ...close].sort((a, b) => tokensOf(a) - tokensOf(b));
  const saved = 1 - tokensOf(frugal!) / tokensOf(best);
  return [
    `${name(best)} scores highest, but ${listOf(close.map(name))} ${close.length > 1 ? "are" : "is"} too close to tell apart on these pull requests.`,
    ...(saved >= WORTH
      ? [`Of these, ${name(frugal!)} uses the fewest tokens: ${formatShare(saved, 1)} less.`]
      : []),
  ].join(" ");
}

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
  tokens: number;
  milliseconds: number;
  /** Trials about which nothing is known, because nobody has tried their pull request. */
  unknown: number;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * What an evaluation will take, from what earlier trials took. Where a model was not tried on a pull
 * request, others were: it takes as much as they did, times what it takes more than they do elsewhere.
 */
export function estimate(
  usual: Json<Usual>[],
  {
    models,
    cases,
    repeats,
    atOnce,
  }: { models: Contender[]; cases: string[]; repeats: number; atOnce: number },
): Estimate {
  const judging = !models[0]?.effort;
  const known = grouped(
    usual.filter(({ effort }) => !effort === judging),
    ({ caseId }) => caseId,
  );
  const mine = (rows: Json<Usual>[] = [], model: Contender) =>
    rows.find((row) => contenderKey(row) === contenderKey(model));
  const trials = models.flatMap((model) => {
    const times = (part: "tokens" | "seconds") => {
      const more = [...known.values()].flatMap((rows) => {
        const own = mine(rows, model);
        const all = mean(rows.map((row) => row[part]));
        return own && all ? [own[part] / all] : [];
      });
      return more.length ? mean(more) : 1;
    };
    const [tokens, seconds] = [times("tokens"), times("seconds")];
    return cases.map((id) => {
      const rows = known.get(id);
      return (
        mine(rows, model) ??
        (rows && {
          tokens: mean(rows.map((row) => row.tokens)) * tokens,
          seconds: mean(rows.map((row) => row.seconds)) * seconds,
        })
      );
    });
  });
  const sure = trials.filter((trial) => trial !== undefined);
  const total = (part: "tokens" | "seconds") =>
    repeats * sure.reduce((sum, trial) => sum + trial[part], 0);
  const longest = Math.max(0, ...sure.map(({ seconds }) => seconds));
  return {
    tokens: total("tokens"),
    milliseconds: 1000 * Math.max(longest, total("seconds") / Math.max(1, atOnce)),
    unknown: repeats * (trials.length - sure.length),
  };
}

/** How long the rest of a running evaluation takes. Null: no trial has ended yet. */
export function leftOf({ results }: Json<EvaluationDetail>, atOnce: number): number | null {
  const known = results.filter(({ seconds }) => seconds).map(({ seconds }) => seconds);
  if (!known.length) return null;
  const seconds = results.reduce(
    (sum, { trials, seconds }) =>
      sum + (trials.waiting + trials.running / 2) * (seconds || mean(known)),
    0,
  );
  return (1000 * seconds) / Math.max(1, atOnce);
}

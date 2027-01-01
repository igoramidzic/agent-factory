/** What came out of auto review's evaluations, in sentences. */

import type {
  Difference,
  EvaluationRow,
  Misjudged,
  ModelResult,
  PastScore,
  Standing,
  TimeResult,
  Tokens,
  TrialStatus,
} from "@af/admin-api";
import type { Json } from "../api";
import { count, formatNumber, listOf } from "../format";
import { contenderKey, namesOf } from "./names";

type Result = Json<ModelResult>;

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

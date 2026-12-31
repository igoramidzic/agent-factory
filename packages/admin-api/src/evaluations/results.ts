/** What the trials say about each model that took part. */

import { BUG_KINDS, CASE_GROUPS, CASE_SEVERITIES, REACHES, type CaseGroup } from "@af/review-cases";
import type { Tokens } from "../chats";
import { grouped, leadOf, scoreOf, sum, type Lead, type Score } from "./score";
import {
  contenderKey,
  groupOf,
  outcomeOf,
  statusesOf,
  type Contender,
  type TestedBug,
  type Trial,
  type TrialStatus,
} from "./trials";

export interface Share {
  count: number;
  of: number;
}

/** What a model made of one group of the pull requests. */
export interface GroupResult {
  group: CaseGroup;
  reviews: number;
  cases: number;
  score: Score | null;
  bugs: Share;
  /** Wrong findings per review. */
  falseAlarms: number;
  /** Reviews that came to no result. */
  unfinished: number;
  /** Per review, on average. */
  tokens: Tokens;
}

/** One size of the changes that differ in nothing else. */
export interface SizeResult {
  /** How many new services came with the same bugs. */
  step: number;
  /** Added and removed, on average. */
  lines: number;
  reviews: number;
  bugs: Share;
  falseAlarms: number;
  /** How much of the change the model was given, from 0 to 1. Null: no review of it says. */
  shown: number | null;
  tokens: Tokens;
  seconds: number;
}

/** How long the reviews of changes of about one size took, in seconds. */
export interface TimeResult {
  /** Added and removed lines: this many or more, and up to so many. Null: there is no upper end. */
  from: number;
  to: number | null;
  reviews: number;
  /** Half of them took this long, or less. */
  median: number;
  /** Nine of ten took this long, or less. Null: there are too few to say. */
  most: number | null;
  longest: number;
}

/** Up to which size a model finds about as much as in the smallest change. */
export interface Handled {
  lines: number;
  /** Nothing bigger was tried. */
  all: boolean;
}

export interface ModelResult extends Contender {
  trials: Record<TrialStatus, number>;
  /** Reviews of changes that are no test of size. The numbers below are about these. */
  reviews: number;
  /** Test cases that they cover. */
  cases: number;
  score: Score | null;
  /**
   * How far the best is ahead of it, on the cases that both have. That can be less than nothing for
   * one that had only a part of them. Null for the best, or with too few cases to compare.
   */
  behind: Lead | null;
  /** Others had many more cases, so its score says less than theirs. */
  partly: boolean;
  bugs: Share;
  severity: Record<TestedBug["severity"], Share>;
  kind: Record<TestedBug["kind"], Share>;
  reach: Record<TestedBug["reach"], Share>;
  /** The same by group, for those that it had. */
  groups: GroupResult[];
  /** Wrong findings per review. */
  falseAlarms: number;
  /** Findings that are right about something that nobody planted, and those without a grade. */
  real: number;
  unclear: number;
  /** Reviews of changes without a bug that raised no false alarm. */
  clean: Share;
  /** Bugs that every try found, of those that any did. Null: nothing was tried twice. */
  steady: Share | null;
  /** Reviews that came to no result. */
  unfinished: number;
  /** Per review, on average. */
  tokens: Tokens;
  /** Of half of the reviews, or less. */
  seconds: number;
  /**
   * How long all of its reviews took, by the size of the change, the smallest first. Those that are a
   * test of size count here. Left out in reports that were saved before this was in them.
   */
  times?: TimeResult[];
  sizes: SizeResult[];
  /** Null: it was not tried on these, or found too little in the smallest to say. */
  handles: Handled | null;
  /** Other models that answered in its place, and in how many reviews. */
  replaced: { model: string; reviews: number }[];
}

/** Found in the smallest change, and of how many, to be able to tell when a model finds less. */
const ENOUGH_FOUND = 3;
const ENOUGH_OF_THEM = 0.25;
/** Of what it finds in the smallest, a model still has to find so much. */
const STILL = 0.8;
/** Where the sizes begin that a time is told for. Bigger ones than the last are not read in full. */
const TIMED_FROM = [0, 100, 500, 1000, 5000];
/** With fewer reviews, nine of ten of them would be all of them. */
const ENOUGH_TIMED = 10;
/** Of the cases that others had, a model needs so many to be ranked among them. */
const NEARLY_ALL = 0.8;

const mean = (values: number[]) => (values.length ? sum(values) / values.length : 0);
export const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const half = sorted.length / 2;
  return sorted.length
    ? (sorted[Math.floor(half)]! + sorted[Math.max(0, Math.ceil(half) - 1)]!) / 2
    : 0;
};
const share = (parts: boolean[]): Share => ({
  count: parts.filter(Boolean).length,
  of: parts.length,
});
const meanTokens = (trials: Trial[]): Tokens => ({
  input: Math.round(mean(trials.map(({ tokens }) => tokens.input))),
  cached: Math.round(mean(trials.map(({ tokens }) => tokens.cached))),
  output: Math.round(mean(trials.map(({ tokens }) => tokens.output))),
});
const linesOf = ({ tested }: Trial) => tested!.lines.added + tested!.lines.removed;

/** Whether each bug was found, over all reviews of the change that has it. */
const looksAt = (trials: Trial[]) =>
  trials.flatMap(({ tested, found }) =>
    tested!.bugs.map((bug) => ({ bug, found: found.includes(bug.id) })),
  );

/** `anthropic:claude-opus-5-6` is served as `claude-opus-5-6`, or with a date behind it. */
const isItself = (model: string, served: string) =>
  served.startsWith(model.slice(model.indexOf(":") + 1).split("@")[0]!);

/** Changes to the same service have the same bugs: `change-size/orders-api-4`. */
const seriesOf = ({ caseId }: Trial) => caseId.slice(0, caseId.lastIndexOf("-"));

/**
 * Of the trials on changes that differ in size, those that say something about it. A service counts
 * that the model had in every size, or the bugs of one size would not be those of the next.
 */
function alike(trials: Trial[]): Trial[] {
  const steps = (some: Trial[]) => new Set(some.map(({ tested }) => tested!.size)).size;
  const series = [...grouped(trials, seriesOf).values()].sort((a, b) => steps(b) - steps(a));
  const whole = series.filter((some) => steps(some) === steps(trials));
  return whole.length ? whole.flat() : (series[0] ?? []);
}

/** How much of each change was given to whoever reviewed it. That is the same for all. */
type Given = Map<string, number>;
const changeOf = ({ caseId, tested }: Trial) => `${caseId} ${tested!.version}`;
const givenIn = (trials: Trial[]): Given =>
  new Map(
    trials.flatMap((trial) =>
      trial.tested && trial.shown !== null ? [[changeOf(trial), trial.shown] as const] : [],
    ),
  );

function sizesOf(trials: Trial[], given: Given): SizeResult[] {
  return [...grouped(alike(trials), ({ tested }) => String(tested!.size))]
    .map(([step, group]) => {
      // A review without a result does not say, but others of the same change do.
      const known = group.flatMap((trial) => given.get(changeOf(trial)) ?? []);
      return {
        step: Number(step),
        lines: Math.round(mean(group.map(linesOf))),
        reviews: group.length,
        bugs: share(looksAt(group).map(({ found }) => found)),
        falseAlarms: mean(group.map(({ verdicts }) => verdicts.false)),
        shown: known.length ? mean(known) : null,
        tokens: meanTokens(group),
        seconds: median(group.map(({ seconds }) => seconds ?? 0)),
      };
    })
    .sort((a, b) => a.step - b.step);
}

/** A few slow reviews would pull an average up, so this says how long most of them took. */
function timesOf(trials: Trial[]): TimeResult[] {
  return TIMED_FROM.flatMap((from, index) => {
    const next = TIMED_FROM[index + 1];
    const seconds = trials
      .filter((trial) => linesOf(trial) >= from && linesOf(trial) < (next ?? Infinity))
      .flatMap(({ seconds }) => seconds ?? [])
      .sort((a, b) => a - b);
    const reviews = seconds.length;
    if (!reviews) return [];
    return [
      {
        from,
        to: next ? next - 1 : null,
        reviews,
        median: median(seconds),
        most: reviews < ENOUGH_TIMED ? null : seconds[Math.ceil(0.9 * reviews) - 1]!,
        longest: seconds.at(-1)!,
      },
    ];
  });
}

/**
 * How much a model finds at each size. A bigger change is no easier. Where it found more in one than in
 * a smaller one, that was chance, and the two even out.
 */
function evened(sizes: SizeResult[]): number[] {
  const parts: (Share & { sizes: number })[] = [];
  for (const { bugs } of sizes) {
    let part = { ...bugs, sizes: 1 };
    for (let last = parts.at(-1); last && last.count / last.of < part.count / part.of;) {
      part = {
        count: last.count + part.count,
        of: last.of + part.of,
        sizes: last.sizes + part.sizes,
      };
      parts.pop();
      last = parts.at(-1);
    }
    parts.push(part);
  }
  return parts.flatMap(({ count, of, sizes }) => Array<number>(sizes).fill(count / of));
}

export function handles(sizes: SizeResult[]): Handled | null {
  const [first] = sizes;
  if (!first || sizes.length < 2 || first.step) return null;
  if (first.bugs.count < Math.max(ENOUGH_FOUND, ENOUGH_OF_THEM * first.bugs.of)) return null;
  const found = evened(sizes);
  const less = found.findIndex((share) => share < STILL * found[0]!);
  return { lines: sizes.at(less < 0 ? -1 : less - 1)!.lines, all: less < 0 };
}

/** What is told of any set of reviews. */
function summaryOf(trials: Trial[]): Omit<GroupResult, "group"> {
  return {
    reviews: trials.length,
    cases: new Set(trials.map(({ caseId }) => caseId)).size,
    score: scoreOf(trials.map(outcomeOf)),
    bugs: share(looksAt(trials).map(({ found }) => found)),
    falseAlarms: mean(trials.map(({ verdicts }) => verdicts.false)),
    unfinished: trials.filter(({ reason }) => reason).length,
    tokens: meanTokens(trials),
  };
}

function resultOf(
  contender: Contender,
  trials: Trial[],
  given: Given,
): Omit<ModelResult, "behind" | "partly"> {
  const done = trials.filter(({ status, tested }) => status === "done" && tested);
  const usual = done.filter(({ tested }) => tested!.size === null);
  const looks = looksAt(usual);
  const by = <K extends "severity" | "kind" | "reach">(part: K, values: readonly string[]) =>
    Object.fromEntries(
      values.map((value) => [
        value,
        share(looks.filter(({ bug }) => bug[part] === value).map(({ found }) => found)),
      ]),
    ) as Record<TestedBug[K], Share>;
  const again = [...grouped(usual, ({ caseId }) => caseId).values()].filter(
    ({ length }) => length > 1,
  );
  const ever = again.flatMap((tries) =>
    [...new Set(tries.flatMap(({ found }) => found))].map((bug) =>
      tries.every(({ found }) => found.includes(bug)),
    ),
  );
  const others = done.map(({ served }) => [
    ...new Set(served.filter((name) => !isItself(contender.model, name))),
  ]);
  const sizes = sizesOf(
    done.filter(({ tested }) => tested!.size !== null),
    given,
  );
  return {
    ...contender,
    trials: statusesOf(trials),
    ...summaryOf(usual),
    severity: by("severity", CASE_SEVERITIES),
    kind: by("kind", BUG_KINDS),
    reach: by("reach", REACHES),
    groups: CASE_GROUPS.flatMap((group) => {
      const mine = usual.filter((trial) => groupOf(trial) === group);
      return mine.length ? [{ group, ...summaryOf(mine) }] : [];
    }),
    real: sum(usual.map(({ verdicts }) => verdicts.real)),
    unclear: sum(usual.map(({ verdicts }) => verdicts.unclear)),
    clean: share(
      usual
        .filter(({ tested, reason }) => !tested!.bugs.length && !reason)
        .map(({ verdicts }) => !verdicts.false),
    ),
    steady: again.length ? share(ever) : null,
    seconds: median(usual.map(({ seconds }) => seconds ?? 0)),
    times: timesOf(done),
    sizes,
    handles: handles(sizes),
    replaced: [...grouped(others.flat(), (name) => name)].map(([model, reviews]) => ({
      model,
      reviews: reviews.length,
    })),
  };
}

/** How much it finds over all sizes, which puts those in an order that have no score. */
const overSizes = ({ sizes }: Pick<ModelResult, "sizes">) =>
  mean(sizes.map(({ bugs }) => bugs.count / bugs.of));

/** Where no bug was planted, the better model is the one that more often raises no false alarm. */
const leftAlone = ({ clean, reviews }: Pick<ModelResult, "clean" | "reviews">) =>
  reviews ? clean.count / reviews : -1;

/** What one evaluation says of its model. Null: it has no trial. */
export const resultIn = (trials: Trial[]): ModelResult | null => resultsOf(trials)[0] ?? null;

/**
 * The models by their score, the best first. Those that had far fewer cases come last, or whoever was
 * only tried on a few easy ones would lead.
 */
export function resultsOf(trials: Trial[]): ModelResult[] {
  const groups = [...grouped(trials, contenderKey).values()];
  const given = givenIn(trials);
  const outcomes = (group: Trial[]) =>
    group.filter(({ status, tested }) => status === "done" && tested?.size === null).map(outcomeOf);
  const results = groups.map((group) => {
    const { model, effort } = group[0]!;
    return { group, result: resultOf({ model, effort }, group, given) };
  });
  const most = Math.max(...results.map(({ result }) => result.cases));
  const ranked = results
    .map((entry) => ({ ...entry, partly: entry.result.cases < NEARLY_ALL * most }))
    .sort(
      (a, b) =>
        Number(a.partly) - Number(b.partly) ||
        (b.result.score?.value ?? -1) - (a.result.score?.value ?? -1) ||
        leftAlone(b.result) - leftAlone(a.result) ||
        a.result.falseAlarms - b.result.falseAlarms ||
        overSizes(b.result) - overSizes(a.result),
    );
  const best = ranked[0]?.result.score ? outcomes(ranked[0].group) : [];
  return ranked.map(({ group, result, partly }, index) => ({
    ...result,
    partly,
    behind: index && result.score ? leadOf(best, outcomes(group)) : null,
  }));
}

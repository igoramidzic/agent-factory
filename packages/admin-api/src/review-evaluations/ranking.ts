/**
 * Three or four evaluations beside each other: which model or which instructions review best. As with
 * two, only the pull requests count that all of them have reviewed.
 */

import { ENOUGH, type Lead } from "../evaluations/statistics";
import { compare, overlooked, shared, type Comparison, type MissedBug } from "./comparison";
import { resultIn, type ModelResult } from "./results";
import { leadOf } from "./score";
import { USUAL_TARGETS } from "./targets";
import { contenderKey, outcomeOf, usual, type Trial } from "./trials";

/** One of them, on what all have reviewed. */
export interface Ranked {
  /** Null: there is nothing that all of them have reviewed. */
  result: ModelResult | null;
  /** How far the best one is ahead of it. Null for the best itself, or when nothing can be said. */
  behind: Lead | null;
}
/** A bug that some of them found, and others never. */
export interface DividingBug extends MissedBug {
  /** Who found it at least once, in the order of the ranking. */
  found: boolean[];
}

export interface Ranking {
  /** What is not the same in all. Empty: they only differ by chance. */
  differs: ("model" | "instructions")[];
  /** Why nobody can say which one is best, as with two. */
  unknown: Comparison["unknown"];
  /** Pull requests that all of them have reviewed. */
  cases: number;
  /** Of the bugs in these, how many all of them found, and none did. */
  found: { all: number; none: number };
  some: DividingBug[];
}

/** The gravest reason first: what has to be put right before the others matter. */
const REASONS: NonNullable<Comparison["unknown"]>[] = [
  "running",
  "mixed",
  "judge",
  "sizes",
  "gaps",
  "few",
];

/**
 * Puts them in order, the best first. Without a word on who is better they keep theirs. `T`: whatever
 * the caller knows of each.
 */
export function rank<T extends { trials: Trial[]; finished: boolean }>(
  sides: T[],
): Ranking & { ranked: (Ranked & { side: T })[] } {
  const all = shared(sides.map(({ trials }) => trials)).map((trials, index) => ({
    side: sides[index]!,
    trials: usual(trials),
    result: resultIn(trials),
  }));
  const cases = new Set(all[0]!.trials.map(({ caseId }) => caseId)).size;
  const said = new Set(
    sides.flatMap((next, index) =>
      sides.slice(index + 1).map(
        (base) =>
          compare({
            next: next.trials,
            base: base.trials,
            finished: next.finished && base.finished,
            targets: USUAL_TARGETS,
          }).unknown,
      ),
    ),
  );
  const unknown = REASONS.find((reason) => said.has(reason)) ?? (cases < ENOUGH ? "few" : null);

  const scoreOf = ({ result }: (typeof all)[number]) => result?.score?.value ?? -1;
  const ordered = unknown ? all : all.toSorted((a, b) => scoreOf(b) - scoreOf(a));
  const outcomes = ordered.map(({ trials }) => trials.map(outcomeOf));

  const missed = ordered.map(({ trials }) => overlooked(trials));
  const keyOf = ({ caseId, bug }: MissedBug) => `${caseId} ${bug.id}`;
  const without = missed.map((bugs) => new Set(bugs.map(keyOf)));
  const bugs = new Map(missed.flat().map((one) => [keyOf(one), one]));
  const divided = [...bugs].map(([key, one]) => ({
    ...one,
    found: without.map((keys) => !keys.has(key)),
  }));
  const none = divided.filter(({ found }) => !found.includes(true)).length;
  const planted = new Map(
    ordered[0]!.trials.map(({ caseId, tested }) => [caseId, tested!.bugs.length]),
  );

  const told = sides.map(({ trials }) =>
    [...new Set(usual(trials).flatMap(({ reviewer }) => reviewer ?? []))].sort().join(),
  );
  const models = sides.map(({ trials }) => (trials[0] ? contenderKey(trials[0]) : ""));
  const vary = (values: string[]) => new Set(values.filter(Boolean)).size > 1;
  return {
    differs: [
      ...(vary(models) ? (["model"] as const) : []),
      ...(vary(told) ? (["instructions"] as const) : []),
    ],
    unknown,
    cases,
    found: {
      all: [...planted.values()].reduce((total, count) => total + count, 0) - divided.length,
      none,
    },
    some: divided.filter(({ found }) => found.includes(true)),
    ranked: ordered.map(({ side, result }, index) => ({
      side,
      result,
      behind: unknown || !index ? null : leadOf(outcomes[0]!, outcomes[index]!),
    })),
  };
}

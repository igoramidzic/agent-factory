/**
 * Two evaluations head to head: which model reviews better, or whether new instructions can take the
 * place of the old ones. Only the pull requests count that both have reviewed, and it says when
 * chance alone could have made the difference.
 */

import { reviewCases } from "@af/review-cases";
import { z } from "zod";
import { ENOUGH, gapOf, grouped, leadOf, partsBy, sum, type Lead, type Part } from "./score";
import { contenderKey, outcomeOf, type TestedBug, type Trial } from "./trials";

/** What new instructions have to reach. All but `failed` go by those that they are compared with. */
export const TARGETS = z.strictObject({
  /** Of a hundred bugs, it may find so many fewer. */
  bugs: z.number().min(0).max(100),
  /** In ten reviews, it may raise so many more false alarms. */
  falseAlarms: z.number().min(0).max(100),
  /** Of a hundred reviews, so many may fail. */
  failed: z.number().min(0).max(100),
  /** It may use so many percent more tokens. Null: any number. */
  tokens: z.number().min(0).max(1000).nullable(),
});
export type Targets = z.output<typeof TARGETS>;
export const USUAL_TARGETS: Targets = { bugs: 0, falseAlarms: 0, failed: 2, tokens: 10 };

export const MEASURES = ["bugs", "falseAlarms", "failed", "tokens"] as const;
export type Measure = (typeof MEASURES)[number];
/** `close`: the target is missed by so little that chance alone could have done it. */
export type CheckState = "met" | "close" | "missed";

/**
 * One number of both: bugs found of a hundred, false alarms in ten reviews, reviews that failed of a
 * hundred, or tokens of one review.
 */
export interface Check {
  measure: Measure;
  base: number;
  next: number;
  /** So far the two could be apart by chance alone. Null: they share too little to say. */
  chance: number | null;
  /** They are no further apart than that. */
  tied: boolean;
  /** The worst that is still fine. Null: there is no target. */
  target: number | null;
  state: CheckState | null;
}

/** A bug that somebody overlooked in every try. */
export interface MissedBug {
  caseId: string;
  bug: TestedBug;
  /** How often it was looked for. */
  tries: number;
}

/** Whether new instructions can take the place of those that they are compared with. */
export interface Release {
  /** `close`: no target is clearly missed, but some are not clearly met. */
  verdict: "ready" | "not_ready" | "close";
  /** Bugs of high severity that the old ones find every time, and the new ones never. */
  lost: (MissedBug & { /** Both tried so often that it is hardly chance. */ sure: boolean })[];
}

export interface Comparison {
  /** What is not the same in the two. `nothing`: they only differ by chance. */
  about: "model" | "instructions" | "both" | "nothing";
  /**
   * Why nothing can be said. `running`: not all reviews are there. `mixed`: the instructions changed
   * while one of the two ran. `judge`: they were not graded alike. `sizes`: all that they share are
   * ever larger changes, which give no score. `few`: they share too few pull requests. `gaps`:
   * something kept too many reviews from a result.
   */
  unknown: "running" | "mixed" | "judge" | "sizes" | "few" | "gaps" | null;
  /** The pull requests that each has reviewed, and those of them that both have. */
  cases: { shared: number; base: number; next: number };
  /** On those that both have. None if there are none. */
  checks: Check[];
  /** How far the score of `next` is ahead. Null: nothing can be said, or there was no bug to find. */
  lead: Lead | null;
  /** Null: something else than the instructions differs, or nothing can be said. */
  release: Release | null;
  /** Of the bugs in them, how many were found at least once. */
  found: { both: number; neither: number };
  /** Bugs that one of them found at least once, and the other one never. */
  only: { base: MissedBug[]; next: MissedBug[] };
}

/** Reviews that say something about a model: they are over, and no test of size. */
export const usual = (trials: Trial[]) =>
  trials.filter(({ status, tested }) => status === "done" && tested?.size === null);

/** Those that should have come to say something, whatever became of them. */
export function wanted(trials: Trial[]): Trial[] {
  const sizes = new Set(reviewCases().flatMap(({ id, size }) => (size === null ? [] : [id])));
  return trials.filter(({ caseId, tested }) =>
    tested ? tested.size === null : !sizes.has(caseId),
  );
}

const PARTS: Record<Measure, { per: number; part: (trial: Trial) => Part }> = {
  bugs: {
    per: 100,
    part: ({ tested, found }) => ({ won: found.length, all: tested!.bugs.length }),
  },
  falseAlarms: { per: 10, part: ({ verdicts }) => ({ won: verdicts.false, all: 1 }) },
  failed: { per: 100, part: ({ reason }) => ({ won: reason ? 1 : 0, all: 1 }) },
  tokens: { per: 1, part: ({ tokens }) => ({ won: tokens.input + tokens.output, all: 1 }) },
};

/** How likely at least so many of them fail, when each one does with this probability. */
function atLeast(count: number, of: number, share: number): number {
  let exactly = (1 - share) ** of;
  let fewer = 0;
  for (let failed = 0; failed < count; failed++) {
    fewer += exactly;
    exactly *= ((of - failed) / (failed + 1)) * (share / (1 - share));
  }
  return 1 - fewer;
}
/** What happens less often than this is not put down to chance. */
const RARE = 0.05;
/** Numbers that only differ in how a computer rounds. */
const SAME = 1e-9;

/** `targets`: null where there is nothing to reach. */
function checkOf(measure: Measure, next: Trial[], base: Trial[], targets: Targets | null): Check {
  const { per, part } = PARTS[measure];
  const [mine, theirs] = [partsBy(next, part), partsBy(base, part)];
  const valueOf = (parts: Map<string, Part>) => {
    const all = sum([...parts.values()].map(({ all }) => all));
    return all ? (per * sum([...parts.values()].map(({ won }) => won))) / all : 0;
  };
  const [value, before] = [valueOf(mine), valueOf(theirs)];
  const gap = gapOf(mine, theirs);
  const check = {
    measure,
    base: before,
    next: value,
    chance: gap && per * gap.chance,
    tied: !gap || gap.tied,
  };
  if (!targets || (measure === "tokens" && targets.tokens === null))
    return { ...check, target: null, state: null };
  if (measure === "failed") {
    const failed = next.filter(({ reason }) => reason).length;
    const target = targets.failed;
    const state =
      value <= target + SAME
        ? "met"
        : atLeast(failed, next.length, target / 100) >= RARE
          ? "close"
          : "missed";
    return { ...check, target, state };
  }
  const target = {
    bugs: Math.max(0, before - targets.bugs),
    falseAlarms: before + targets.falseAlarms,
    tokens: before * (1 + (targets.tokens ?? 0) / 100),
  }[measure];
  const worse = measure === "bugs" ? target - value : value - target;
  const state = worse <= SAME ? "met" : gap && worse <= per * gap.chance ? "close" : "missed";
  return { ...check, target, state };
}

const triesOf = (trials: Trial[]) => [...grouped(trials, ({ caseId }) => caseId).values()];

/** The bugs that were found in no try. */
export const overlooked = (trials: Trial[]): MissedBug[] =>
  triesOf(usual(trials)).flatMap((tries) =>
    tries[0]!
      .tested!.bugs.filter(({ id }) => !tries.some(({ found }) => found.includes(id)))
      .map((bug) => ({ caseId: tries[0]!.caseId, bug, tries: tries.length })),
  );

/** The reviews of the pull requests that both have, and that were the same in both. */
export function shared(next: Trial[], base: Trial[]): [Trial[], Trial[]] {
  const nameOf = ({ caseId, tested }: Trial) => `${caseId} ${tested!.version}`;
  const over = (trials: Trial[]) =>
    trials.filter(({ status, tested }) => status === "done" && tested);
  const [mine, theirs] = [over(next), over(base)];
  const [had, has] = [new Set(theirs.map(nameOf)), new Set(mine.map(nameOf))];
  return [
    mine.filter((trial) => had.has(nameOf(trial))),
    theirs.filter((trial) => has.has(nameOf(trial))),
  ];
}

const versions = (trials: Trial[], whose: "reviewer" | "judge") =>
  new Set(trials.flatMap((trial) => trial[whose] ?? []));
/** Nobody can say otherwise of one that has no such version: none of its reviews got that far. */
const isSame = (one: Set<string>, other: Set<string>) =>
  !one.size ||
  !other.size ||
  (one.size === other.size && [...one].every((version) => other.has(version)));

/** Of the reviews that both should have, so many need a result. The rest could be the hard ones. */
const NEARLY_ALL = 0.9;
/**
 * With fewer tries, finding a bug every time and never are often the same. Among as many bugs as there
 * are here, some would come out like this between two versions that do not differ at all.
 */
const SURE = 3;

function releaseOf(next: Trial[], base: Trial[], checks: Check[]): Release {
  const before = grouped(base, ({ caseId }) => caseId);
  const lost = overlooked(next).flatMap(({ caseId, bug, tries }) => {
    const theirs = before.get(caseId)!;
    return bug.severity === "high" && theirs.every(({ found }) => found.includes(bug.id))
      ? [{ caseId, bug, tries, sure: Math.min(tries, theirs.length) >= SURE }]
      : [];
  });
  const states = checks.map(({ state }) => state);
  const verdict =
    states.includes("missed") || lost.some(({ sure }) => sure)
      ? "not_ready"
      : states.includes("close") || lost.length
        ? "close"
        : "ready";
  return { verdict, lost };
}

/** What `next` does better or worse than `base`. Each has the trials of one evaluation. */
export function compare({
  next,
  base,
  finished,
  targets,
}: {
  next: Trial[];
  base: Trial[];
  /** Both of them are. */
  finished: boolean;
  targets: Targets;
}): Comparison {
  const [all, others] = shared(next, base);
  const [mine, theirs] = [usual(all), usual(others)];
  const reviewed = (trials: Trial[]) => new Set(usual(trials).map(({ caseId }) => caseId)).size;
  const cases = { shared: reviewed(mine), base: reviewed(base), next: reviewed(next) };

  const [told, before] = [versions(usual(next), "reviewer"), versions(usual(base), "reviewer")];
  const [graded, judged] = [versions(mine, "judge"), versions(theirs, "judge")];
  const sameModel = !!next[0] && !!base[0] && contenderKey(next[0]) === contenderKey(base[0]);
  const sameWords = isSame(told, before);
  const about = sameModel ? (sameWords ? "nothing" : "instructions") : sameWords ? "model" : "both";
  const sameJudge = next[0]?.judgeModel === base[0]?.judgeModel && isSame(graded, judged);

  const has = [next, base].map((trials) => new Set(trials.map(({ caseId }) => caseId)));
  const complete = [next, base].every((trials) => {
    const due = wanted(trials).filter(({ caseId }) => has.every((ids) => ids.has(caseId)));
    return due.filter(({ status }) => status === "done").length >= NEARLY_ALL * due.length;
  });
  const unknown = !finished
    ? "running"
    : told.size > 1 || before.size > 1 || graded.size > 1 || judged.size > 1
      ? "mixed"
      : !sameJudge
        ? "judge"
        : !cases.shared && all.length
          ? "sizes"
          : !complete
            ? "gaps"
            : cases.shared < ENOUGH
              ? "few"
              : null;

  const released = !unknown && about === "instructions";
  const checks = cases.shared
    ? MEASURES.map((measure) => checkOf(measure, mine, theirs, released ? targets : null))
    : [];
  const keyOf = ({ caseId, bug }: MissedBug) => `${caseId} ${bug.id}`;
  const [missed, overlookedBefore] = [overlooked(mine), overlooked(theirs)];
  const [mineMissed, theyMissed] = [missed, overlookedBefore].map(
    (bugs) => new Set(bugs.map(keyOf)),
  ) as [Set<string>, Set<string>];
  const only = {
    base: missed.filter((one) => !theyMissed.has(keyOf(one))),
    next: overlookedBefore.filter((one) => !mineMissed.has(keyOf(one))),
  };
  const planted = sum(triesOf(mine).map(([one]) => one!.tested!.bugs.length));
  const neither = missed.length - only.base.length;
  return {
    about,
    unknown,
    cases,
    checks,
    lead: unknown ? null : leadOf(mine.map(outcomeOf), theirs.map(outcomeOf)),
    release: released ? releaseOf(mine, theirs, checks) : null,
    found: { both: planted - neither - only.base.length - only.next.length, neither },
    only,
  };
}

/**
 * What decides whether a version of auto review can be released, and which model it should use. Both
 * go by the pull requests that both sides have reviewed, and say when chance alone could have made
 * the difference.
 */

import { reviewCases } from "@af/review-cases";
import { z } from "zod";
import type { ModelResult } from "./results";
import { ENOUGH, gapOf, grouped, partsBy, sum, type Part } from "./score";
import { contenderKey, type Contender, type TestedBug, type Trial } from "./trials";

/** What a version has to reach. All but `failed` go by the version that is in use now. */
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
 * One number of a version beside that of the version in use: bugs found of a hundred, false alarms in
 * ten reviews, reviews that failed of a hundred, or tokens of one review.
 */
export interface Check {
  measure: Measure;
  /** Null: there is no version to compare with. */
  current: number | null;
  next: number;
  /** The worst that is still fine. Null: there is no target. */
  target: number | null;
  /** So far the two could be apart by chance alone. */
  chance: number | null;
  state: CheckState | null;
}

/** A bug that somebody overlooked in every try. */
export interface MissedBug {
  caseId: string;
  bug: TestedBug;
  /** How often it was looked for. */
  tries: number;
}

export interface Release {
  /** `close`: no target is clearly missed, but some are not clearly met. */
  verdict: "ready" | "not_ready" | "close" | "unknown";
  /**
   * Why nothing can be said. `running`: not all reviews are there. `no_current`: there is nothing to
   * compare with. `mixed`: the instructions changed while one of the two ran. `no_model`: no model was
   * tried in both. `judge`: they were not graded alike. `gaps`: something kept too many reviews from
   * a result. `few`: they share too few pull requests.
   */
  unknown: "running" | "no_current" | "mixed" | "no_model" | "judge" | "gaps" | "few" | null;
  /** The model that both versions were tried with. */
  contender: Contender | null;
  /** The pull requests that both have reviewed. */
  cases: number;
  checks: Check[];
  /** Bugs of high severity that the version in use finds every time, and this one never. */
  lost: (MissedBug & { /** Both tried so often that it is hardly chance. */ sure: boolean })[];
}

export interface Choice {
  /** `use`: nothing says how the model that is in use now would do. */
  verdict: "keep" | "switch" | "use" | "unknown";
  /**
   * `best`: it reviews clearly best. `frugal`: others are as good as far as anybody can tell, and this
   * one uses the fewest tokens, or hardly more. For the rest it is why nothing can be said. `sizes`:
   * all they had were ever larger changes, which give no score. `unscored`: fewer than two have one.
   */
  why: "best" | "frugal" | "running" | "alone" | "sizes" | "unscored" | "few" | "mixed";
  /** The one to use. */
  model: Contender | null;
  inUse: Contender | null;
  /** Those that are as good as the best, with it. */
  level: Contender[];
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

const usedBy = ({ tokens }: Pick<Trial, "tokens">) => tokens.input + tokens.output;
const PARTS: Record<Measure, { per: number; part: (trial: Trial) => Part }> = {
  bugs: {
    per: 100,
    part: ({ tested, found }) => ({ won: found.length, all: tested!.bugs.length }),
  },
  falseAlarms: { per: 10, part: ({ verdicts }) => ({ won: verdicts.false, all: 1 }) },
  failed: { per: 100, part: ({ reason }) => ({ won: reason ? 1 : 0, all: 1 }) },
  tokens: { per: 1, part: (trial) => ({ won: usedBy(trial), all: 1 }) },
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

function checkOf(measure: Measure, next: Trial[], current: Trial[], targets: Targets): Check {
  const { per, part } = PARTS[measure];
  const [mine, theirs] = [partsBy(next, part), partsBy(current, part)];
  const valueOf = (parts: Map<string, Part>) => {
    const all = sum([...parts.values()].map(({ all }) => all));
    return all ? (per * sum([...parts.values()].map(({ won }) => won))) / all : 0;
  };
  const now = current.length ? valueOf(theirs) : null;
  const value = valueOf(mine);
  const gap = gapOf(mine, theirs);
  const check = { measure, current: now, next: value, chance: gap && per * gap.chance };
  if (measure === "failed") {
    const failed = next.filter(({ reason }) => reason).length;
    const target = targets.failed;
    const state =
      value <= target + SAME
        ? ("met" as const)
        : atLeast(failed, next.length, target / 100) >= RARE
          ? ("close" as const)
          : ("missed" as const);
    return { ...check, target, state: next.length ? state : null };
  }
  if (now === null || (measure === "tokens" && targets.tokens === null))
    return { ...check, target: null, state: null };
  const target =
    measure === "bugs"
      ? Math.max(0, now - targets.bugs)
      : measure === "falseAlarms"
        ? now + targets.falseAlarms
        : now * (1 + targets.tokens! / 100);
  const worse = measure === "bugs" ? target - value : value - target;
  const state = worse <= SAME ? "met" : gap && worse <= per * gap.chance ? "close" : "missed";
  return { ...check, target, state };
}

const triesOf = (trials: Trial[]) => [...grouped(trials, ({ caseId }) => caseId).values()];

/** The bugs that one model found in none of its tries. */
export const overlooked = (trials: Trial[]): MissedBug[] =>
  triesOf(usual(trials)).flatMap((tries) =>
    tries[0]!
      .tested!.bugs.filter(({ id }) => !tries.some(({ found }) => found.includes(id)))
      .map((bug) => ({ caseId: tries[0]!.caseId, bug, tries: tries.length })),
  );

/** The reviews of the pull requests that both have, and that were the same in both. */
export function shared(next: Trial[], current: Trial[]): [Trial[], Trial[]] {
  const nameOf = ({ caseId, tested }: Trial) => `${caseId} ${tested!.version}`;
  const [mine, theirs] = [new Set(next.map(nameOf)), new Set(current.map(nameOf))];
  return [
    next.filter((trial) => theirs.has(nameOf(trial))),
    current.filter((trial) => mine.has(nameOf(trial))),
  ];
}

const several = (trials: Trial[], part: "reviewer" | "judge") =>
  new Set(trials.flatMap((trial) => trial[part] ?? [])).size > 1;
const only = (trials: Trial[], part: "judge" | "judgeModel") =>
  trials.find((trial) => trial[part])?.[part] ?? null;

/** Of its reviews, so many need a result. The rest could be the hard ones. */
const NEARLY_ALL = 0.9;
/**
 * With fewer tries, finding a bug every time and never are often the same. Among as many bugs as there
 * are here, some would come out like this between two versions that do not differ at all.
 */
const SURE = 3;

/** Whether a version can take the place of the one that is in use, both with the same model. */
export function releaseOf({
  next,
  current,
  finished,
  prefer,
  targets,
}: {
  /** All trials of the evaluation, and of that of the version in use. Null: there is none. */
  next: Trial[];
  current: Trial[] | null;
  /** Both of them are. */
  finished: boolean;
  /** The models that matter most, the first one first. */
  prefer: Contender[];
  targets: Targets;
}): Release {
  const by = (trials: Trial[], contender: Contender | undefined) =>
    trials.filter((trial) => contender && contenderKey(trial) === contenderKey(contender));
  const [mine, theirs] = [usual(next), usual(current ?? [])];
  const contender =
    prefer.find((one) => by(mine, one).length && by(theirs, one).length) ??
    prefer.find((one) => by(mine, one).length);
  const [ours, before] = [by(mine, contender), by(theirs, contender)];
  const complete = (trials: Trial[], done: Trial[]) =>
    done.length >= NEARLY_ALL * by(wanted(trials), contender).length;
  const [both, other] = shared(ours, before);
  const cases = triesOf(both).length;
  const unknown: Release["unknown"] = !finished
    ? "running"
    : !current
      ? "no_current"
      : !before.length
        ? "no_model"
        : [ours, before].some((some) => several(some, "reviewer") || several(some, "judge"))
          ? "mixed"
          : only(ours, "judgeModel") !== only(before, "judgeModel") ||
              only(ours, "judge") !== only(before, "judge")
            ? "judge"
            : cases < ENOUGH
              ? "few"
              : !complete(next, ours) || !complete(current, before)
                ? "gaps"
                : null;
  // What cannot be compared still says how this version does on its own.
  const [rows, against] = unknown ? [ours, []] : [both, other];
  const checks = MEASURES.map((measure) => checkOf(measure, rows, against, targets));
  if (unknown)
    return {
      verdict: "unknown",
      unknown,
      contender: contender ?? null,
      cases,
      checks,
      lost: [],
    };
  const always = grouped(other, ({ caseId }) => caseId);
  const lost = overlooked(both).flatMap(({ caseId, bug, tries }) => {
    const theirs = always.get(caseId)!;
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
  return { verdict, unknown: null, contender: contender!, cases, checks, lost };
}

const spent = ({ tokens }: Pick<ModelResult, "tokens">) => tokens.input + tokens.output;
/** A model is not worth changing for less than this. */
const WORTH = 0.1;

/** Which of the models to use, when the results are as clear as they will get. */
export function choiceOf(
  results: ModelResult[],
  { inUse, finished, mixed }: { inUse: Contender | null; finished: boolean; mixed: boolean },
): Choice {
  const scored = results.filter(({ score }) => score);
  const plain = ({ model, effort }: Contender): Contender => ({ model, effort });
  const nothing = (why: Choice["why"]): Choice => ({
    verdict: "unknown",
    why,
    model: null,
    inUse,
    level: [],
  });
  if (!finished) return nothing("running");
  if (mixed) return nothing("mixed");
  if (results.length < 2) return nothing("alone");
  const [best, ...others] = scored;
  if (!best || !others.length)
    return nothing(
      results.every(({ reviews }) => !reviews) && results.some(({ sizes }) => sizes.length)
        ? "sizes"
        : "unscored",
    );
  if (others.some(({ behind }) => !behind)) return nothing("few");
  // One that does better on what both have is no worse, whatever the scores say.
  const level = [best, ...others.filter(({ behind }) => behind!.tied || behind!.by < 0)];
  const frugal = level.reduce((least, one) => (spent(one) < spent(least) ? one : least));
  const mine = inUse && level.find((one) => contenderKey(one) === contenderKey(inUse));
  const tried = inUse && results.some((one) => contenderKey(one) === contenderKey(inUse));
  const why = level.length > 1 ? "frugal" : "best";
  const kept = mine && spent(mine) * (1 - WORTH) <= spent(frugal) ? mine : null;
  return {
    verdict: kept ? "keep" : tried ? "switch" : "use",
    why,
    model: plain(kept ?? frugal),
    inUse,
    level: level.map(plain),
  };
}

/**
 * What an evaluation says to whoever decides about auto review, by itself and beside another one. The
 * pages only put it into words.
 */

import { CASE_GROUPS, reviewCases, type CaseGroup } from "@af/review-cases";
import type { Database, Query } from "../database";
import { feedback, type Feedback, type Tally } from "../findings";
import {
  compare,
  overlooked,
  shared,
  TARGETS,
  usual,
  USUAL_TARGETS,
  wanted,
  type Comparison,
  type MissedBug,
  type Targets,
} from "./comparison";
import { evaluationIn, type Evaluation } from "./evaluations";
import {
  changesOfInstructions,
  evaluationRefs,
  type EvaluationRef,
  type InstructionChange,
} from "./instructions";
import { judgedIn, knownIn, type JudgeResult } from "./judges";
import { resultIn, type ModelResult, type Share } from "./results";
import { ENOUGH, grouped, sum } from "./score";
import { AGREES, SAMPLED } from "./standing";
import {
  trialRows,
  trialsWhere,
  type Contender,
  type InstructionsFor,
  type Obstacle,
  type Shortfall,
  type Trial,
} from "./trials";

/** An evaluation as a report names it. Who started it is nobody's business there. */
export interface Reported extends Omit<Evaluation, "startedBy" | "trials" | "stopped"> {
  /** Pull requests in it, and how often the model gets each. */
  cases: number;
  repeats: number;
}

export interface DescribedBug extends MissedBug {
  /** The title of its pull request. */
  title: string;
  group: CaseGroup;
}
export interface ReportedBug extends DescribedBug {
  /** It was found in another evaluation, so it can be. */
  foundElsewhere: boolean;
}

/** How far the grades can be trusted that all of this is made of. */
export interface JudgeTrust {
  model: string | null;
  /** The model that reviewed also graded, so these are its own findings. */
  itself: boolean;
  /** What it made of findings with a known grade, told the same as here. Null: it was not tried. */
  tested: JudgeResult | null;
  /** Findings picked at random that a person has looked at, and those where both said the same. */
  sample: Share & {
    /** How many were picked. */
    size: number;
  };
}

export interface Coverage {
  cases: number;
  of: number;
  bugs: number;
  clean: number;
}

/** How one model reviews, with one judge. */
export interface Report {
  evaluation: Reported;
  result: ModelResult;
  /** What reviews real requests now, and what it is told. Null: auto review has not said so. */
  inUse: (Contender & { instructions: string | null }) | null;
  /** The bugs that it found in no try, the gravest first. */
  missed: ReportedBug[];
  /** Reviews that came to nothing because of the model. They count as if it had found nothing. */
  shortfalls: { reason: Shortfall; reviews: number }[];
  /** Reviews that something else kept from a result. They do not count. */
  obstacles: { reason: Obstacle; reviews: number }[];
  judge: JudgeTrust;
  /** How people took the findings on real requests in the last weeks. Null: there were none. */
  people: { weeks: number; tally: Tally; objections: Feedback["objections"] } | null;
  /** What it was tried on, of all that there is. */
  covered: ({ group: CaseGroup } & Coverage)[];
  /** The same for the changes that only differ in size. They give no score. */
  larger: Coverage;
  languages: string[];
}

export interface ReportAnswer {
  /** All evaluations of reviewers, the newest first, to choose from. */
  evaluations: EvaluationRef[];
  /** Null: there is no evaluation yet, or none of its reviews is there. */
  report: Report | null;
}

/** `next` beside `base`, on what both have reviewed. */
export interface Compared extends Omit<Comparison, "only"> {
  base: Reported;
  next: Reported;
  /** Null: they share nothing. */
  results: { base: ModelResult; next: ModelResult } | null;
  /** The gravest first. */
  only: { base: DescribedBug[]; next: DescribedBug[] };
  targets: Targets & {
    /** Nobody has changed them. */
    usual: boolean;
  };
  /** What changed from `base` in what they were told. Null: the text of one of the two is lost. */
  changes: Record<InstructionsFor, InstructionChange[] | null>;
}

export interface ComparisonAnswer {
  /** All evaluations of reviewers, the newest first, with what each shares with `chosen`. */
  evaluations: (EvaluationRef & { shared: number })[];
  /** The one that is compared. Null: there is no evaluation yet. */
  chosen: string | null;
  /**
   * With another one, whichever of the two is older as `base`. Null: there is no other one that shares
   * enough with it, and nobody chose one.
   */
  comparison: Compared | null;
}

async function targetsIn(db: Query): Promise<Compared["targets"]> {
  const [row] = await trialRows<{ value: unknown }>(db, "SELECT value FROM targets");
  // Those of another version of this app may lack one, or have one that is gone.
  const { success, data } = TARGETS.safeParse(row?.value);
  return success ? { ...data, usual: false } : { ...USUAL_TARGETS, usual: true };
}

/** Null goes back to the usual ones. */
export const setTargets = (
  database: Database,
  targets: Targets | null,
  by: string | null,
): Promise<void> =>
  database.change("reviews", async (db) => {
    await db.query(
      targets
        ? `INSERT INTO targets(value,set_by) VALUES($1,$2)
           ON CONFLICT (one) DO UPDATE SET value=$1,set_by=$2,set_at=now()`
        : "DELETE FROM targets",
      targets ? [JSON.stringify(targets), by] : [],
    );
  });

const WEEKS = 12;
const GRAVITY = ["high", "medium", "low"];

const reported = (
  { startedBy: _, trials: __, stopped: ___, ...evaluation }: Evaluation,
  trials: Trial[],
): Reported => ({
  ...evaluation,
  cases: new Set(trials.map(({ caseId }) => caseId)).size,
  repeats: Math.max(1, ...trials.map(({ repeat }) => repeat)),
});

const told = (whom: InstructionsFor, one: Evaluation) => one.instructions[whom].at(-1);

/** What the judge made of findings with a known grade, while it was told the same as in these trials. */
async function testedJudge(db: Query, model: string | null, version: string | undefined) {
  if (!model || !version) return null;
  const versions = new Map(reviewCases().map(({ id, version }) => [id, version]));
  const trials = (
    await trialsWhere(
      db,
      `e.kind='judges' AND t.status='done' AND t.tested IS NOT NULL AND t.model=$1
         AND t.judge_version=$2`,
      [model, version],
    )
  ).filter(({ caseId, tested }) => versions.get(caseId) === tested!.version);
  return judgedIn(trials, await knownIn(db, trials));
}

async function sampleOf(db: Query, id: string): Promise<JudgeTrust["sample"]> {
  const [row] = await trialRows<JudgeTrust["sample"]>(
    db,
    `SELECT count(*)::int AS size,(count(*) FILTER (WHERE f.ruling IS NOT NULL))::int AS of,
       (count(*) FILTER (WHERE ${AGREES}))::int AS count
     FROM (${SAMPLED("$1")}) f`,
    [id],
  );
  return row ?? { size: 0, of: 0, count: 0 };
}

/** With the titles of their pull requests, the gravest first. */
function describedBugs(bugs: MissedBug[]): DescribedBug[] {
  const cases = new Map(reviewCases().map((test) => [test.id, test]));
  return bugs
    .map((one) => ({
      ...one,
      title: cases.get(one.caseId)?.request.title ?? one.caseId,
      group: cases.get(one.caseId)?.group ?? ("standard" as const),
    }))
    .sort(
      (a, b) =>
        GRAVITY.indexOf(a.bug.severity) - GRAVITY.indexOf(b.bug.severity) || b.tries - a.tries,
    );
}

/** Which of them any other evaluation found, while the pull request was the same. */
async function foundElsewhere(db: Query, trials: Trial[], missed: DescribedBug[]) {
  const [one] = trials;
  const versions = new Map(usual(trials).map(({ caseId, tested }) => [caseId, tested!.version]));
  const others = await trialsWhere(
    db,
    `e.kind='reviews' AND t.status='done' AND t.evaluation_id<>$1 AND t.case_id=ANY($2)`,
    [one!.evaluation, [...new Set(missed.map(({ caseId }) => caseId))]],
  );
  const found = new Set(
    others
      .filter(({ caseId, tested }) => tested?.version === versions.get(caseId))
      .flatMap(({ caseId, found }) => found.map((bug) => `${caseId} ${bug}`)),
  );
  return missed
    .map((one) => ({ ...one, foundElsewhere: found.has(`${one.caseId} ${one.bug.id}`) }))
    .sort(
      (a, b) =>
        GRAVITY.indexOf(a.bug.severity) - GRAVITY.indexOf(b.bug.severity) ||
        Number(b.foundElsewhere) - Number(a.foundElsewhere),
    );
}

function coveredBy(trials: Trial[]): Pick<Report, "covered" | "larger" | "languages"> {
  const had = new Set(trials.map(({ caseId }) => caseId));
  const all = reviewCases();
  const coverageOf = (there: typeof all): Coverage => {
    const tried = there.filter(({ id }) => had.has(id));
    return {
      cases: tried.length,
      of: there.length,
      bugs: sum(tried.map(({ bugs }) => bugs.length)),
      clean: tried.filter(({ bugs }) => !bugs.length).length,
    };
  };
  const languages = all
    .filter(({ id, size }) => size === null && had.has(id))
    .map(({ codebase }) => codebase.language);
  return {
    covered: CASE_GROUPS.flatMap((group) => {
      const there = all.filter((test) => test.size === null && test.group === group);
      return there.length ? [{ group, ...coverageOf(there) }] : [];
    }),
    larger: coverageOf(all.filter(({ size }) => size !== null)),
    languages: [...new Set(languages)].sort(),
  };
}

/** How people took what auto review said of real requests, all models and versions together. */
async function peopleSay(database: Database): Promise<Report["people"]> {
  const { periods, objections } = await feedback(database, {
    last: WEEKS,
    unit: "week",
    zone: "UTC",
  });
  const names = Object.keys(periods[0] ?? {}).filter((name) => name !== "start") as (keyof Tally)[];
  const tally = Object.fromEntries(
    names.map((name) => [name, sum(periods.map((period) => period[name]))]),
  ) as unknown as Tally;
  return tally.findings ? { weeks: WEEKS, tally, objections } : null;
}

const reviewers = async (db: Query) =>
  (await evaluationRefs(db)).filter(({ kind }) => kind === "reviews");
/** The one with this ID, or the newest one that is over. */
const chosenIn = (evaluations: EvaluationRef[], id: string | undefined) =>
  id
    ? evaluations.find((one) => one.id === id)
    : (evaluations.find(({ finished }) => finished) ?? evaluations[0]);

/** The report on one evaluation, or on the newest one. */
export async function reportOn(
  database: Database,
  { id, works }: { id?: string | undefined; works: boolean },
): Promise<ReportAnswer> {
  const { evaluations, report } = await database.read("reviews", async (db) => {
    const evaluations = await reviewers(db);
    const chosen = chosenIn(evaluations, id);
    if (!chosen) return { evaluations, report: null };
    const { evaluation, trials } = await evaluationIn(db, { id: chosen.id, works });
    const result = resultIn(trials);
    if (!result?.trials.done) return { evaluations, report: null };
    const [inUse] = await trialRows<NonNullable<Report["inUse"]>>(
      db,
      "SELECT model,effort,reviewer_version AS instructions FROM settings",
    );
    const failed = wanted(trials).filter(({ status }) => status === "failed");
    const reasons = <T extends string>(some: Trial[]) =>
      [...grouped(some, ({ reason }) => reason ?? "unknown")].map(([reason, group]) => ({
        reason: reason as T,
        reviews: group.length,
      }));
    return {
      evaluations,
      report: {
        evaluation: reported(evaluation, trials),
        result,
        inUse: inUse ?? null,
        missed: await foundElsewhere(db, trials, describedBugs(overlooked(trials))),
        shortfalls: reasons<Shortfall>(usual(trials).filter(({ reason }) => reason)),
        obstacles: reasons<Obstacle>(failed),
        judge: {
          model: evaluation.judge,
          itself: evaluation.judge === evaluation.model,
          tested: await testedJudge(db, evaluation.judge, told("judge", evaluation)),
          sample: await sampleOf(db, evaluation.id),
        },
        ...coveredBy(trials),
      },
    };
  });
  return { evaluations, report: report && { ...report, people: await peopleSay(database) } };
}

/** How many pull requests each evaluation has reviewed that this one has reviewed as well. */
async function sharedWith(db: Query, id: string): Promise<Map<string, number>> {
  const rows = await trialRows<{ id: string; cases: number }>(
    db,
    `SELECT t.evaluation_id AS id,count(DISTINCT t.case_id)::int AS cases FROM trials t
       JOIN (SELECT DISTINCT case_id,tested->'version' AS version FROM trials
         WHERE evaluation_id=$1 AND status='done') mine
       ON mine.case_id=t.case_id AND mine.version=t.tested->'version'
     WHERE t.status='done' AND t.tested->'size'='null' GROUP BY 1`,
    [id],
  );
  return new Map(rows.map(({ id, cases }) => [id, cases]));
}

/**
 * One evaluation, or the newest one, beside another one. `against`: that other one. Without it, the
 * one that shares the most with it, of those that the same judge has graded, and the newest of these.
 */
export function comparisonOn(
  database: Database,
  { id, against, works }: { id?: string | undefined; against?: string | undefined; works: boolean },
): Promise<ComparisonAnswer> {
  return database.read("reviews", async (db) => {
    const refs = await reviewers(db);
    const chosen = chosenIn(refs, id);
    if (!chosen) return { evaluations: [], chosen: null, comparison: null };
    const common = await sharedWith(db, chosen.id);
    const evaluations = refs.map((one) => ({ ...one, shared: common.get(one.id) ?? 0 }));
    const others = evaluations.filter((one) => one.id !== chosen.id);
    const other = against
      ? others.find((one) => one.id === against)
      : others
          .filter(
            ({ finished, shared, judge }) => finished && shared >= ENOUGH && judge === chosen.judge,
          )
          // Equal ones keep their order, the newest first.
          .toSorted((a, b) => b.shared - a.shared)[0];
    if (!other) return { evaluations, chosen: chosen.id, comparison: null };
    // The newer one stands first in the list. Nobody asks whether old instructions can replace new ones.
    const [newer, older] = refs.filter(({ id }) => id === chosen.id || id === other.id);
    const next = await evaluationIn(db, { id: newer!.id, works });
    const base = await evaluationIn(db, { id: older!.id, works });
    const targets = await targetsIn(db);
    const { only, ...comparison } = compare({
      next: next.trials,
      base: base.trials,
      finished: [next, base].every(({ evaluation }) => evaluation.state === "finished"),
      targets,
    });
    const [now, was] = shared(next.trials, base.trials).map(resultIn);
    const changed = async (whom: InstructionsFor) => {
      const [had, has] = [told(whom, base.evaluation), told(whom, next.evaluation)];
      return had && has ? changesOfInstructions(db, had, has) : null;
    };
    return {
      evaluations,
      chosen: chosen.id,
      comparison: {
        ...comparison,
        base: reported(base.evaluation, base.trials),
        next: reported(next.evaluation, next.trials),
        results: now && was ? { base: was, next: now } : null,
        only: { base: describedBugs(only.base), next: describedBugs(only.next) },
        targets,
        changes: { reviewer: await changed("reviewer"), judge: await changed("judge") },
      },
    };
  });
}

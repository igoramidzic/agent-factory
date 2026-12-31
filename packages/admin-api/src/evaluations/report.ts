/**
 * What an evaluation says to whoever decides about auto review, by itself and beside another one. The
 * pages only put it into words.
 */

import { CASE_GROUPS, reviewCases, type CaseGroup } from "@af/review-cases";
import type { Database, Query } from "../database";
import { feedback, type Feedback, type Tally } from "../findings";
import { NotFound } from "../http";
import { reportsOn, type ReportRef } from "../reports";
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
  knownVersions,
  type EvaluationRef,
  type InstructionChange,
  type KnownVersion,
} from "./instructions";
import { judgedIn, knownIn, type JudgeResult } from "./judges";
import { rank, type DividingBug, type Ranked, type Ranking } from "./ranking";
import { resultIn, type ModelResult, type Share } from "./results";
import { grouped, sum } from "./score";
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

/** Three or four of them, the best first, on what all have reviewed. */
export interface RankedReviews extends Omit<Ranking, "some"> {
  ranked: (Ranked & { evaluation: Reported })[];
  /** The gravest first. */
  some: (DescribedBug & Pick<DividingBug, "found">)[];
}

/** What a report says of its evaluations: of one, of two, or of more. */
export type ReviewContent =
  | { kind: "report"; report: Report }
  | { kind: "comparison"; comparison: Compared }
  | { kind: "ranking"; ranking: RankedReviews };
/** With the days by which people call the instructions, which are kept with a saved report. */
export type ReviewReport = ReviewContent & { versions: KnownVersion[] };

/** What a report on some evaluations would say now. */
export interface ReviewPreview {
  /** All evaluations of reviewers, the newest first, with what each shares with all of `chosen`. */
  evaluations: (EvaluationRef & { shared: number })[];
  /** Those that it is about. Empty: there is no evaluation yet. */
  chosen: string[];
  /** Null: nothing of them is there yet. */
  content: ReviewReport | null;
  /** Any of them still goes on. */
  running: boolean;
  /** Reports on the same evaluations that were saved before, the newest first. */
  saved: ReportRef[];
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
function describedBugs<T extends MissedBug>(bugs: T[]): (T & DescribedBug)[] {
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

export const reviewers = async (db: Query) =>
  (await evaluationRefs(db)).filter(({ kind }) => kind === "reviews");
/** What a report on one evaluation is made of. Null: none of its reviews is there yet. */
async function reportIn(
  db: Query,
  { evaluation, trials }: Found,
): Promise<Omit<Report, "people"> | null> {
  const result = resultIn(trials);
  if (!result?.trials.done) return null;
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
  };
}

/** One beside the one before it. */
async function comparisonIn(db: Query, next: Found, base: Found): Promise<Compared> {
  const targets = await targetsIn(db);
  const { only, ...comparison } = compare({
    next: next.trials,
    base: base.trials,
    finished: isOver(next) && isOver(base),
    targets,
  });
  const [now, was] = shared([next.trials, base.trials]).map(resultIn);
  const changed = async (whom: InstructionsFor) => {
    const [had, has] = [told(whom, base.evaluation), told(whom, next.evaluation)];
    return had && has ? changesOfInstructions(db, had, has) : null;
  };
  return {
    ...comparison,
    base: reported(base.evaluation, base.trials),
    next: reported(next.evaluation, next.trials),
    results: now && was ? { base: was, next: now } : null,
    only: { base: describedBugs(only.base), next: describedBugs(only.next) },
    targets,
    changes: { reviewer: await changed("reviewer"), judge: await changed("judge") },
  };
}

function rankingIn(all: Found[]): RankedReviews {
  const { ranked, some, ...ranking } = rank(all.map((one) => ({ ...one, finished: isOver(one) })));
  return {
    ...ranking,
    ranked: ranked.map(({ side, ...one }) => ({
      ...one,
      evaluation: reported(side.evaluation, side.trials),
    })),
    some: describedBugs(some),
  };
}

type Found = Awaited<ReturnType<typeof evaluationIn>>;
const isOver = ({ evaluation }: Found) => evaluation.state === "finished";

/** How many pull requests each evaluation has reviewed that all of these have reviewed as well. */
async function sharedWith(db: Query, ids: string[]): Promise<Map<string, number>> {
  const rows = await trialRows<{ id: string; cases: number }>(
    db,
    `SELECT t.evaluation_id AS id,count(DISTINCT t.case_id)::int AS cases FROM trials t
       JOIN (SELECT case_id,tested->'version' AS version FROM trials
         WHERE evaluation_id=ANY($1::uuid[]) AND status='done' GROUP BY 1,2
         HAVING count(DISTINCT evaluation_id)=cardinality($1::uuid[])) mine
       ON mine.case_id=t.case_id AND mine.version=t.tested->'version'
     WHERE t.status='done' AND t.tested->'size'='null' GROUP BY 1`,
    [ids],
  );
  return new Map(rows.map(({ id, cases }) => [id, cases]));
}

/**
 * What a report on these evaluations says now. The newest one of two is what somebody thinks of
 * changing to. Without any, it is about the newest one that is over.
 */
export async function previewReviews(
  database: Database,
  { of, works }: { of: string[]; works: boolean },
): Promise<ReviewPreview> {
  const { content, ...preview } = await database.read("reviews", async (db) => {
    const refs = await reviewers(db);
    const newest = refs.find(({ finished }) => finished) ?? refs[0];
    const ids = of.length ? of : newest ? [newest.id] : [];
    const chosen = refs.filter(({ id }) => ids.includes(id)).map(({ id }) => id);
    if (chosen.length < ids.length)
      throw new NotFound("One of these evaluations is not there. Somebody may have deleted it.");
    const all: Found[] = [];
    for (const id of chosen) all.push(await evaluationIn(db, { id, works }));
    const common = await sharedWith(db, chosen);
    const [one, other] = all;
    const contentOf = async () => {
      if (!one || all.some(({ trials }) => !trials.some(({ status }) => status === "done")))
        return null;
      if (!other) {
        const report = await reportIn(db, one);
        return report && { kind: "report" as const, report };
      }
      return all.length > 2
        ? { kind: "ranking" as const, ranking: rankingIn(all) }
        : { kind: "comparison" as const, comparison: await comparisonIn(db, one, other) };
    };
    return {
      evaluations: refs.map((ref) => ({ ...ref, shared: common.get(ref.id) ?? 0 })),
      chosen,
      running: all.some(({ evaluation }) => evaluation.state === "running"),
      saved: await reportsOn(db, chosen),
      content: await contentOf(),
    };
  });
  if (!content) return { ...preview, content };
  const versions = await knownVersions(database);
  return {
    ...preview,
    content:
      content.kind === "report"
        ? {
            kind: "report",
            report: { ...content.report, people: await peopleSay(database) },
            versions,
          }
        : { ...content, versions },
  };
}

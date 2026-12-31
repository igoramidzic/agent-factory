/**
 * What an evaluation says to whoever decides: whether a version of auto review can be released, and
 * which model it should use. The pages only put it into words.
 */

import { CASE_GROUPS, reviewCases, type CaseGroup } from "@af/review-cases";
import type { Database, Query } from "../database";
import { feedback, type Feedback, type Tally } from "../findings";
import { evaluationIn, type Evaluation } from "./evaluations";
import {
  changesOfInstructions,
  evaluationRefs,
  type EvaluationRef,
  type InstructionChange,
} from "./instructions";
import { judgesOf, knownIn, type JudgeResult } from "./judges";
import {
  choiceOf,
  overlooked,
  releaseOf,
  shared,
  TARGETS,
  usual,
  USUAL_TARGETS,
  wanted,
  type Choice,
  type MissedBug,
  type Release,
  type Targets,
} from "./release";
import { resultsOf, type ModelResult, type Share } from "./results";
import { ENOUGH, grouped, sum } from "./score";
import { AGREES, reviewerSettings, SAMPLED } from "./standing";
import {
  contenderKey,
  trialRows,
  trialsWhere,
  type Contender,
  type InstructionsFor,
  type Obstacle,
  type Shortfall,
  type Trial,
} from "./trials";

/** An evaluation as the report names it. Who started it is nobody's business there. */
export interface Reported extends Omit<Evaluation, "startedBy" | "trials" | "stopped"> {
  models: Contender[];
  /** Pull requests in it, and how often each model gets each. */
  cases: number;
  repeats: number;
}

export interface ReportedBug extends MissedBug {
  /** The title of its pull request. */
  title: string;
  group: CaseGroup;
  /** Another model found it, or the version in use did. */
  foundByOthers: boolean;
}

/** How far the grades can be trusted that all of this is made of. */
export interface JudgeTrust {
  model: string | null;
  /** It graded its own findings among those of others. */
  contestant: boolean;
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

export interface Report {
  /** The evaluation that the report is about. */
  next: Reported;
  /** That of the version in use now. Null: there is none to compare with. */
  current: Reported | null;
  targets: Targets & {
    /** Nobody has changed them. */
    usual: boolean;
  };
  release: Release;
  choice: Choice;
  /** What changed in what the models are told. Null: the text of one of the two is lost. */
  changes: Record<InstructionsFor, InstructionChange[] | null> | null;
  /** All models of the evaluation, the best first. */
  results: ModelResult[];
  /** The model of the release, in both versions, on what both have reviewed. */
  pair: { current: ModelResult; next: ModelResult } | null;
  /** The model that the numbers on top and the missed bugs are about. */
  subject: Contender | null;
  /** The bugs that it found in no try, the gravest first. */
  missed: ReportedBug[];
  /** Reviews that came to nothing because of the model. They count as if it had found nothing. */
  shortfalls: (Contender & { reason: Shortfall; reviews: number })[];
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
  /** Null: there is no evaluation yet. */
  report: Report | null;
}

export async function targetsIn(db: Query): Promise<Report["targets"]> {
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

const contendersIn = (trials: Trial[]): Contender[] =>
  [...grouped(trials, contenderKey).values()].map(([one]) => ({
    model: one!.model,
    effort: one!.effort,
  }));
const isBy = (contender: Contender | null) => (trial: Contender) =>
  !!contender && contenderKey(trial) === contenderKey(contender);

function reported(
  { startedBy: _, trials: __, stopped: ___, ...evaluation }: Evaluation,
  trials: Trial[],
) {
  return {
    ...evaluation,
    models: contendersIn(trials),
    cases: new Set(trials.map(({ caseId }) => caseId)).size,
    repeats: Math.max(1, ...trials.map(({ repeat }) => repeat)),
  };
}

/**
 * The newest one before it that can be compared: it is over, had another version of the instructions,
 * and enough of the same pull requests with one of the same models.
 */
async function before(
  db: Query,
  one: EvaluationRef,
  all: EvaluationRef[],
): Promise<EvaluationRef | undefined> {
  const told = one.instructions.reviewer;
  const earlier = all.filter(
    ({ createdAt, finished, instructions: { reviewer } }) =>
      createdAt < one.createdAt &&
      finished &&
      reviewer.length > 0 &&
      !reviewer.some((version) => told.includes(version)),
  );
  const alike = await trialRows<{ id: string }>(
    db,
    `SELECT t.evaluation_id AS id FROM trials t JOIN trials mine ON mine.case_id=t.case_id
       AND mine.model=t.model AND mine.effort IS NOT DISTINCT FROM t.effort
       AND mine.tested->'version'=t.tested->'version'
     WHERE mine.evaluation_id=$1 AND t.evaluation_id=ANY($2) AND t.tested->'size'='null'
       AND mine.status='done' AND t.status='done'
     GROUP BY t.evaluation_id,t.model,t.effort HAVING count(DISTINCT t.case_id)>=$3`,
    [one.id, earlier.map(({ id }) => id), ENOUGH],
  );
  return earlier.find(({ id }) => alike.some((other) => other.id === id));
}

function trustIn(trials: Trial[], models: Contender[]) {
  const model = trials.find(({ judgeModel }) => judgeModel)?.judgeModel ?? null;
  return { model, contestant: models.some((one) => one.model === model) };
}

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
  return judgesOf(trials, await knownIn(db, trials))[0] ?? null;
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

/** The titles, and which of them only somebody else found. */
function describedBugs(missed: MissedBug[], others: Trial[]): ReportedBug[] {
  const cases = new Map(reviewCases().map((test) => [test.id, test]));
  const found = new Set(
    others.flatMap(({ caseId, found }) => found.map((bug) => `${caseId} ${bug}`)),
  );
  return missed
    .map((one) => ({
      ...one,
      title: cases.get(one.caseId)?.request.title ?? one.caseId,
      group: cases.get(one.caseId)?.group ?? ("standard" as const),
      foundByOthers: found.has(`${one.caseId} ${one.bug.id}`),
    }))
    .sort(
      (a, b) =>
        GRAVITY.indexOf(a.bug.severity) - GRAVITY.indexOf(b.bug.severity) ||
        Number(b.foundByOthers) - Number(a.foundByOthers) ||
        b.tries - a.tries,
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

/**
 * The report on one evaluation, or on the newest one. `against`: that of the version in use now, or
 * null for none. Without it, the newest one before that can be compared.
 */
export async function reportOn(
  database: Database,
  {
    id,
    against,
    works,
  }: { id?: string | undefined; against?: string | null | undefined; works: boolean },
): Promise<ReportAnswer> {
  const { evaluations, report } = await database.read("reviews", async (db) => {
    const evaluations = (await evaluationRefs(db)).filter(({ kind }) => kind === "reviews");
    const chosen = id
      ? evaluations.find((one) => one.id === id)
      : (evaluations.find(({ finished }) => finished) ?? evaluations[0]);
    if (!chosen) return { evaluations, report: null };
    const other =
      against === undefined
        ? await before(db, chosen, evaluations)
        : evaluations.find((one) => one.id === against);
    const { evaluation, trials } = await evaluationIn(db, { id: chosen.id, works });
    const earlier = other && (await evaluationIn(db, { id: other.id, works }));
    const settings = await reviewerSettings(db);
    const inUse = settings && { model: settings.model, effort: settings.effort };
    const targets = await targetsIn(db);

    const results = resultsOf(trials);
    const finished = evaluation.state === "finished";
    const choice = choiceOf(results, {
      inUse,
      finished,
      mixed: evaluation.instructions.reviewer.length > 1,
    });
    const release = releaseOf({
      next: trials,
      current: earlier?.trials ?? null,
      finished: finished && (!earlier || earlier.evaluation.state === "finished"),
      // What is in use matters most. Then what is about to be, and then what reviews best.
      prefer: [...(inUse ? [inUse] : []), ...(choice.model ? [choice.model] : []), ...results],
      targets,
    });
    const compared = earlier && release.verdict !== "unknown";
    const subject = compared
      ? release.contender
      : (choice.model ?? release.contender ?? contendersIn(trials)[0] ?? null);
    const isIt = isBy(subject);
    const mine = usual(trials).filter(isIt);
    const others = [
      ...usual(trials).filter((trial) => !isIt(trial)),
      ...usual(earlier?.trials ?? []).filter(isIt),
    ];
    const pair = compared ? pairOf(mine, usual(earlier.trials).filter(isIt)) : null;
    const judge = trustIn(trials, contendersIn(trials));
    const told = (whom: InstructionsFor, one: Evaluation) => one.instructions[whom].at(-1);
    const changed = async (whom: InstructionsFor) => {
      const [had, has] = [told(whom, earlier!.evaluation), told(whom, evaluation)];
      return had && has ? changesOfInstructions(db, had, has) : null;
    };
    const failed = wanted(trials).filter(({ status }) => status === "failed");
    return {
      evaluations,
      report: {
        next: reported(evaluation, trials),
        current: earlier ? reported(earlier.evaluation, earlier.trials) : null,
        targets,
        release,
        choice,
        changes: earlier
          ? { reviewer: await changed("reviewer"), judge: await changed("judge") }
          : null,
        results,
        pair,
        subject,
        missed: describedBugs(overlooked(mine), others),
        shortfalls: [
          ...grouped(
            usual(trials).filter(({ reason }) => reason),
            (trial) => `${contenderKey(trial)} ${trial.reason}`,
          ).values(),
        ].map((group) => ({
          model: group[0]!.model,
          effort: group[0]!.effort,
          reason: group[0]!.reason as Shortfall,
          reviews: group.length,
        })),
        obstacles: [...grouped(failed, ({ reason }) => reason ?? "unknown")].map(
          ([reason, group]) => ({ reason: reason as Obstacle, reviews: group.length }),
        ),
        judge: {
          ...judge,
          tested: await testedJudge(db, judge.model, told("judge", evaluation)),
          sample: await sampleOf(db, evaluation.id),
        },
        ...coveredBy(trials),
      },
    };
  });
  return { evaluations, report: report && { ...report, people: await peopleSay(database) } };
}

/** What one model made of the pull requests that both versions have reviewed. */
function pairOf(next: Trial[], current: Trial[]): Report["pair"] {
  const [[now], [was]] = shared(next, current).map((trials) => resultsOf(trials)) as [
    ModelResult[],
    ModelResult[],
  ];
  return now && was ? { current: was, next: now } : null;
}

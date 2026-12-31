/** Evaluations with the reviewer: how each is doing and what came out, and how to start one. */

import { EFFORTS } from "@af/core";
import { reviewCases, type ReviewCase } from "@af/review-cases";
import { z } from "zod";
import type { Tokens } from "../chats";
import type { Database, Query } from "../database";
import { NotFound, Refused } from "../http";
import {
  agreedIn,
  judgedIn,
  knownIn,
  misjudgedOf,
  type JudgeResult,
  type Misjudged,
} from "./judges";
import { usual } from "./comparison";
import { median, resultIn, type Handled, type ModelResult, type Share } from "./results";
import { grouped } from "./score";
import {
  allTokens,
  hasTrials,
  TOLD,
  trialRows,
  trialsWhere,
  TRIAL_STATUS,
  type Contender,
  type EvaluationKind,
  type InstructionsFor,
  type Obstacle,
  type Shortfall,
  type TestedBug,
  type Trial,
  type TrialStatus,
  type Verdict,
} from "./trials";

/**
 * `running`: trials run or wait for a place. `stopped`: some are left that nobody runs. `finished`:
 * none is left.
 */
export type EvaluationState = "running" | "stopped" | "finished";
/**
 * Why no trial of it starts any more. `person`: somebody stopped it. `tokens`: it has used as many as
 * it may. `limit`: the account of a provider has used up what it may. `key`: a provider does not let
 * this account in. `closed`: the admin app on the machine that ran it has ended.
 */
export type StopReason = "person" | "tokens" | "limit" | "key" | "closed";

/** One model, which reviews or is tried as a judge. */
export interface Evaluation extends Contender {
  id: string;
  name: string;
  kind: EvaluationKind;
  /** The versions of what the reviewer and the judge were told. With more than one, that changed while it ran. */
  instructions: Record<InstructionsFor, string[]>;
  /** The model that grades. Null when the model itself is tried as a judge. */
  judge: string | null;
  startedBy: string | null;
  createdAt: Date;
  state: EvaluationState;
  stopped: StopReason | null;
  trials: Record<TrialStatus, number>;
  /** When the last trial ended. */
  lastAt: Date | null;
  /** Used so far by all that ran, the judge and what came to nothing included. */
  used: number;
  /** No trial starts once this many are used. */
  tokenLimit: number | null;
}

export interface EvaluationRow extends Evaluation {
  /** So far. That of a judge is how many in a hundred of the known grades it gave as well. */
  score: number | null;
  /** Up to which size of a change it finds as much. */
  handles: Handled | null;
  /** Pull requests in it, and how often the model gets each. */
  cases: number;
  repeats: number;
}

/** A test case in an evaluation, as it was then. */
export interface EvaluationCase {
  id: string;
  title: string;
  /** The name of its codebase. */
  codebase: string;
  lines: number;
  bugs: number;
  size: number | null;
  /** That half of its tries took, or less. Null: none is over. */
  seconds: number | null;
  /** It is not the same any more, or gone. */
  changed: boolean;
}

/** One trial in the table of all. */
export interface TrialCell {
  id: string;
  caseId: string;
  repeat: number;
  status: TrialStatus;
  reason: Shortfall | Obstacle | null;
  planted: number;
  found: number;
  verdicts: Record<Verdict, number>;
  /** That its model took. */
  seconds: number | null;
  /** Of the grades that were known, those that a judge gave as well. Null when the model reviews. */
  agreed: Share | null;
}

/** A planted bug, and what each review that is over made of it. */
export interface SoughtBug extends TestedBug {
  caseId: string;
  tries: { trial: string; repeat: number; found: boolean }[];
}

export interface EvaluationDetail extends Evaluation {
  /** What came out of its reviews. Null when the model is tried as a judge. */
  result: ModelResult | null;
  /** How far it can be trusted as a judge. Null when it reviews. */
  judged: JudgeResult | null;
  cases: EvaluationCase[];
  cells: TrialCell[];
  /** Of the reviews that count in the score. None when the model is tried as a judge. */
  sought: SoughtBug[];
  misjudged: Misjudged[];
  /** What the model used in all of its trials. */
  modelTokens: Tokens;
  /** What the judge used, which is not what the model did. */
  judgeTokens: Tokens;
}

const LIST = 20;

const EVALUATION = `e.id,e.name,e.kind,e.model,e.effort,e.judge,e.started_by AS "startedBy",
  e.created_at AS "createdAt",e.token_limit::float8 AS "tokenLimit",c.*,
  CASE WHEN c.trials->>'waiting'='0' AND c.trials->>'running'='0' THEN 'finished'
    WHEN e.stopped_at IS NOT NULL AND c.trials->>'running'='0' THEN 'stopped'
    ELSE 'running' END AS state,e.stopped_because AS stopped`;
const EVALUATIONS = `evaluations e CROSS JOIN LATERAL (
  SELECT jsonb_build_object(${(["waiting", "running", "done", "failed"] as const)
    .map((status) => `'${status}',count(*) FILTER (WHERE ${TRIAL_STATUS}='${status}')`)
    .join(",")}) AS trials,max(t.finished_at) AS "lastAt",
    ${TOLD} AS instructions,
    coalesce(sum(t.input_tokens+t.output_tokens+t.judge_input_tokens+t.judge_output_tokens
      +t.lost_tokens),0)::float8 AS used
  FROM trials t WHERE t.evaluation_id=e.id) c`;

const casesById = () => new Map(reviewCases().map((test) => [test.id, test]));

/** Without anybody who runs trials, one that has some left does not go on, whatever its row says. */
const asItIs = <T extends Evaluation>(evaluation: T, works: boolean): T =>
  works || evaluation.state !== "running"
    ? evaluation
    : { ...evaluation, state: "stopped", stopped: evaluation.stopped ?? "closed" };

/** Those that go on or wait for their turn, apart from the others, which come in pages. */
export interface EvaluationList {
  /** Of both kinds, in the order in which they run. */
  active: EvaluationRow[];
  /** What the others here are. A reviewer and a judge are not measured alike. */
  kind: EvaluationKind | "all";
  rows: EvaluationRow[];
  /** How many others there are of each kind. */
  totals: Record<EvaluationKind, number>;
}

export const EVALUATION_KINDS = ["reviews", "judges"] as const satisfies EvaluationKind[];

/** `works`: whether anybody runs trials now. Without that, none goes on. */
export async function listEvaluations(
  database: Database,
  { kind, skip, works }: { kind: EvaluationList["kind"]; skip: number; works: boolean },
): Promise<EvaluationList> {
  return database.read("reviews", async (db) => {
    const totals = { reviews: 0, judges: 0 };
    if (!(await hasTrials(db))) return { active: [], kind, rows: [], totals };
    const all = `(SELECT ${EVALUATION} FROM ${EVALUATIONS}) e`;
    const active = works
      ? await db.query<Evaluation>(
          `SELECT * FROM ${all} WHERE state='running' ORDER BY "createdAt",id`,
        )
      : { rows: [] };
    const over = "(state<>'running' OR NOT $1::boolean)";
    const counts = await db.query<{ kind: EvaluationKind; count: number }>(
      `SELECT kind,count(*)::int AS count FROM ${all} WHERE ${over} GROUP BY kind`,
      [works],
    );
    for (const { kind, count } of counts.rows) totals[kind] = count;
    const past = await db.query<Evaluation>(
      `SELECT * FROM ${all} WHERE ${over} AND $2 IN (kind,'all')
       ORDER BY "createdAt" DESC,id LIMIT ${LIST} OFFSET $3`,
      [works, kind, skip],
    );
    const rows = await summed(db, [
      ...active.rows,
      ...past.rows.map((evaluation) => asItIs(evaluation, works)),
    ]);
    return {
      active: rows.slice(0, active.rows.length),
      kind,
      rows: rows.slice(active.rows.length),
      totals,
    };
  });
}

/** Of a hundred grades that were known, those that a judge gave as well. */
function agreement({ right, wrong }: JudgeResult): number | null {
  const of = right.of + wrong.of;
  return of ? (100 * (right.count + wrong.count)) / of : null;
}

/** With what came out of each so far. */
async function summed(db: Query, evaluations: Evaluation[]): Promise<EvaluationRow[]> {
  const all = await trialsWhere(db, "e.id=ANY($1::uuid[])", [evaluations.map(({ id }) => id)]);
  const trials = grouped(all, ({ evaluation }) => evaluation);
  const judges = new Set(evaluations.flatMap(({ id, kind }) => (kind === "judges" ? [id] : [])));
  const known = await knownIn(
    db,
    all.filter(({ evaluation }) => judges.has(evaluation)),
  );
  return evaluations.map((evaluation) => {
    const mine = trials.get(evaluation.id) ?? [];
    const judged = evaluation.kind === "judges" ? judgedIn(mine, known) : null;
    const result = evaluation.kind === "reviews" ? resultIn(mine) : null;
    return {
      ...evaluation,
      score: judged ? agreement(judged) : (result?.score?.value ?? null),
      handles: result?.handles ?? null,
      cases: new Set(mine.map(({ caseId }) => caseId)).size,
      repeats: Math.max(1, ...mine.map(({ repeat }) => repeat)),
    };
  });
}

/** The cases of some trials. What a trial says of its case goes before how it is now. */
function casesOf(trials: Trial[]): EvaluationCase[] {
  const now = casesById();
  return [...grouped(trials, ({ caseId }) => caseId)]
    .map(([id, tries]) => {
      const tested = tries.find((trial) => trial.tested)?.tested;
      const test = now.get(id);
      const seconds = tries.flatMap((trial) =>
        trial.status === "done" ? (trial.seconds ?? []) : [],
      );
      const { added, removed } = tested?.lines ?? test?.lines ?? { added: 0, removed: 0 };
      return {
        id,
        title: test?.request.title ?? id,
        lines: added + removed,
        codebase: test?.codebase.name ?? id.split("/")[0]!,
        bugs: (tested ?? test)?.bugs.length ?? 0,
        size: tested?.size ?? test?.size ?? null,
        seconds: seconds.length ? median(seconds) : null,
        changed: !test || (!!tested && tested.version !== test.version),
      };
    })
    .sort((a, b) => (a.size ?? -1) - (b.size ?? -1) || (a.id < b.id ? -1 : 1));
}

/** Each bug once, with all the reviews that could have found it. */
function soughtIn(trials: Trial[]): SoughtBug[] {
  const looks = usual(trials).flatMap(({ id, caseId, repeat, tested, found }) =>
    tested!.bugs.map((bug) => ({
      bug: { ...bug, caseId },
      look: { trial: id, repeat, found: found.includes(bug.id) },
    })),
  );
  return [...grouped(looks, ({ bug }) => `${bug.caseId} ${bug.id}`).values()].map((mine) => ({
    ...mine[0]!.bug,
    tries: mine.map(({ look }) => look).sort((a, b) => a.repeat - b.repeat),
  }));
}

const GONE = "There is no such evaluation. Somebody may have deleted it.";

/** An evaluation as it is now, with its trials. */
export async function evaluationIn(
  db: Query,
  { id, works }: { id: string; works: boolean },
): Promise<{ evaluation: Evaluation; trials: Trial[] }> {
  const [evaluation] = await trialRows<Evaluation>(
    db,
    `SELECT ${EVALUATION} FROM ${EVALUATIONS} WHERE e.id=$1`,
    [id],
  );
  if (!evaluation) throw new NotFound(GONE);
  return { evaluation: asItIs(evaluation, works), trials: await trialsWhere(db, "e.id=$1", [id]) };
}

export async function describeEvaluation(
  database: Database,
  one: { id: string; works: boolean },
): Promise<EvaluationDetail> {
  return database.read("reviews", async (db) => {
    const { evaluation, trials } = await evaluationIn(db, one);
    const judging = evaluation.kind === "judges";
    const known = judging ? await knownIn(db, trials) : [];
    const agreed = agreedIn(known);
    return {
      ...evaluation,
      result: judging ? null : resultIn(trials),
      judged: judging ? judgedIn(trials, known) : null,
      cases: casesOf(trials),
      cells: trials.map(
        ({ id, caseId, repeat, status, reason, tested, found, verdicts, seconds }) => ({
          id,
          caseId,
          repeat,
          status,
          reason,
          verdicts,
          seconds: status === "done" ? seconds : null,
          planted: tested?.bugs.length ?? 0,
          found: found.length,
          agreed: agreed.get(id) ?? null,
        }),
      ),
      sought: judging ? [] : soughtIn(trials),
      misjudged: misjudgedOf(known, trials),
      modelTokens: allTokens(trials.map(({ tokens }) => tokens)),
      judgeTokens: allTokens(trials.map(({ judgeTokens }) => judgeTokens)),
    };
  });
}

const tokenLimit = z.int().min(1).max(1e12).nullable();
export const NEW_EVALUATION = z.strictObject({
  name: z.string().trim().max(120),
  kind: z.enum(EVALUATION_KINDS),
  model: z.string().min(1).max(200),
  /** Null for a judge, which always thinks as much. */
  effort: z.enum(EFFORTS).nullable(),
  /** Null when the model is tried as a judge itself. */
  judge: z.string().min(1).max(200).nullable(),
  cases: z.array(z.string().min(1).max(200)).min(1).max(500),
  repeats: z.int().min(1).max(5),
  tokenLimit,
});
export type NewEvaluation = z.output<typeof NEW_EVALUATION>;
export const CONTINUED = z.strictObject({ tokenLimit });

/** The most trials of one evaluation. */
export const MOST_TRIALS = 2000;

/**
 * Adds an evaluation with all its trials. The model gets each case once before it gets one again, and
 * the cases come in an order by chance. So what is there says something at any time.
 */
export async function createEvaluation(
  database: Database,
  { name, kind, model, effort, judge, cases, repeats, tokenLimit }: NewEvaluation,
  { by, available, works }: { by: string | null; available: string[]; works: boolean },
): Promise<{ id: string }> {
  const judging = kind === "judges";
  const known = casesById();
  const tests = [...new Set(cases)].map((id) => known.get(id));
  if (tests.includes(undefined) || (judging && !tests.every(canJudge)))
    throw new Refused("One of these pull requests is not there any more. Open the form again.");
  for (const name of [model, ...(judging || !judge ? [] : [judge])])
    if (!available.includes(name)) throw new Refused(`${name} is not one of the models here.`);
  if (!judging && !judge) throw new Refused("Choose a model that grades.");
  const count = tests.length * repeats;
  if (count > MOST_TRIALS)
    throw new Refused(`These are ${count} trials. One evaluation can have ${MOST_TRIALS}.`);
  return database.change("reviews", async (db) => {
    if (!works) await leave(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO evaluations(name,kind,model,effort,judge,started_by,token_limit)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, kind, model, judging ? null : effort, judging ? null : judge, by, tokenLimit],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(evaluation_id,position,model,effort,case_id,repeat)
       SELECT e.id,row_number() OVER (ORDER BY r,md5(concat(e.id,r,c.id)))-1,e.model,e.effort,c.id,r
       FROM evaluations e,unnest($2::text[]) AS c(id),generate_series(1,$3::int) AS r WHERE e.id=$1`,
      [id, tests.map((test) => test!.id), repeats],
    );
    return { id };
  });
}

/** Whether findings on it have a grade that can be compared with what a judge says. */
const canJudge = (test: ReviewCase | undefined): boolean =>
  test?.size === null && test.labelled.length > 0;

/**
 * What was left when the last one who ran trials went away waits until somebody lets it go on. It
 * would otherwise go first, and use tokens that nobody expects any more.
 */
const leave = (db: Query) =>
  db.query(
    `UPDATE evaluations e SET stopped_at=now(),stopped_because='closed' WHERE stopped_at IS NULL
       AND EXISTS (SELECT FROM trials t WHERE t.evaluation_id=e.id AND t.status IN ('queued','running'))`,
  );

/** Its state, for whoever is about to change it. */
async function held(db: Query, id: string) {
  await db.query("SELECT FROM evaluations WHERE id=$1 FOR UPDATE", [id]);
  const { rows } = await db.query<Evaluation>(
    `SELECT ${EVALUATION} FROM ${EVALUATIONS} WHERE e.id=$1`,
    [id],
  );
  if (!rows[0]) throw new NotFound(GONE);
  return rows[0];
}

/** Starts no more of its trials. Those that run end within half a minute, and wait again. */
export const stopEvaluation = (database: Database, id: string): Promise<void> =>
  database.change("reviews", async (db) => {
    const { state } = await held(db, id);
    if (state === "finished") throw new Refused("It has finished in the meantime.");
    await db.query(
      `UPDATE evaluations SET stopped_because='person',stopped_at=coalesce(stopped_at,now())
       WHERE id=$1`,
      [id],
    );
  });

/** Runs what is left of it, and once more what failed. */
export const continueEvaluation = (
  database: Database,
  id: string,
  { tokenLimit, works }: z.output<typeof CONTINUED> & { works: boolean },
): Promise<void> =>
  database.change("reviews", async (db) => {
    if (!works) await leave(db);
    const { trials, used } = await held(db, id);
    if (!trials.waiting && !trials.failed) throw new Refused("Nothing of it is left to run.");
    if (tokenLimit !== null && tokenLimit <= used)
      throw new Refused("It has used more tokens than that already.");
    await db.query(
      `UPDATE evaluations SET stopped_because=NULL,stopped_at=NULL,token_limit=$2 WHERE id=$1`,
      [id, tokenLimit],
    );
    await db.query(
      `UPDATE trials SET status='queued',attempts=0,reason=NULL,due_at=now(),finished_at=NULL
       WHERE evaluation_id=$1 AND status IN ('queued','failed')`,
      [id],
    );
  });

export const deleteEvaluation = (database: Database, id: string): Promise<void> =>
  database.change("reviews", async (db) => {
    await held(db, id);
    await db.query("DELETE FROM evaluations WHERE id=$1", [id]);
  });

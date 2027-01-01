/** Evaluations with the reviewer: how each is doing and what came out. */

import { reviewCases } from "@af/review-cases";
import type { Tokens } from "../chats";
import type { Database, Query } from "../database";
import { asItIs, GONE, type EvaluationState, type StopReason } from "../evaluations/state";
import { grouped, type Share } from "../evaluations/statistics";
import { allTokens } from "../evaluations/tokens";
import { NotFound } from "../http";
import {
  agreedIn,
  judgedIn,
  knownIn,
  misjudgedOf,
  type JudgeResult,
  type Misjudged,
} from "./judges";
import { median, resultIn, type Handled, type ModelResult } from "./results";
import {
  hasTrials,
  TOLD,
  trialRows,
  trialsWhere,
  TRIAL_STATUS,
  usual,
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
/** All tokens of some trials, with those of the judge and of tries that came to nothing. */
export const USED = `coalesce(sum(t.input_tokens+t.output_tokens+t.judge_input_tokens
  +t.judge_output_tokens+t.lost_tokens),0)::float8`;
const EVALUATIONS = `evaluations e CROSS JOIN LATERAL (
  SELECT jsonb_build_object(${(["waiting", "running", "done", "failed"] as const)
    .map((status) => `'${status}',count(*) FILTER (WHERE ${TRIAL_STATUS}='${status}')`)
    .join(",")}) AS trials,max(t.finished_at) AS "lastAt",
    ${TOLD} AS instructions,${USED} AS used
  FROM trials t WHERE t.evaluation_id=e.id) c`;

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
  const now = new Map(reviewCases().map((test) => [test.id, test]));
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

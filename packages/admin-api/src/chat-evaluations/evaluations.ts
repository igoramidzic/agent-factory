/** The evaluations of the chats: how each is doing and what came out. */

import type { Database, Query } from "../database";
import { asItIs, GONE, type EvaluationState, type StopReason } from "../evaluations/state";
import { grouped, sum } from "../evaluations/statistics";
import { NotFound, type Listed } from "../http";
import { judgedOf, type ChatJudgeResult } from "./judges";
import { liveIn, type ChatLive } from "./moments";
import {
  longOnes,
  passedOf,
  rowsOf,
  tallyOf,
  toolsOf,
  type ChatRow,
  type ChatTally,
  type ChatTool,
} from "./results";
import { chatScoreOf, type ChatScore } from "./score";
import {
  hasTables,
  trialsWhere,
  useOf,
  type ChatEvaluationKind,
  type ChatTrial,
  type ChatUse,
} from "./trials";

/** Why no test chat of it starts any more. Chats have no limit for their tokens. */
export type ChatStop = Exclude<StopReason, "tokens">;

/** Who takes part. Only `chats` have an agent, and only those with long chats a person. */
export interface ChatRoles {
  model: string | null;
  person: string | null;
  judge: string | null;
}

export interface ChatEvaluation extends ChatRoles {
  id: string;
  kind: ChatEvaluationKind;
  name: string;
  startedBy: string | null;
  createdAt: Date;
  state: EvaluationState;
  stopped: ChatStop | null;
  /** Each test chat is held so often. A short one that misses gets a few more. */
  tries: number;
  /** The commit that was tested. */
  revision: string | null;
  /** Tells the files that the chats ran on from any others. Null: it is from before this was kept. */
  code: string | null;
  /** When the last test chat ended. */
  lastAt: Date | null;
  use: ChatUse;
  /** Tokens of attempts that came to nothing. */
  lost: number;
}

/** What the short chats of an evaluation came to. */
export interface ShortResult {
  tests: number;
  tally: ChatTally;
  /** Null: too little is over to tell. */
  passed: boolean | null;
}
export interface LongResult {
  tests: number;
  /** Null: none of them is graded yet. */
  score: ChatScore | null;
}

export interface ChatEvaluationRow extends ChatEvaluation {
  /** Null: it has none. */
  short: ShortResult | null;
  long: LongResult | null;
  /** Of an evaluation that tries a judge. */
  judged: Omit<ChatJudgeResult, "rows"> | null;
  trials: { done: number; of: number };
}

export interface ChatEvaluationDetail extends Omit<ChatEvaluationRow, "judged"> {
  rows: ChatRow[];
  tools: ChatTool[];
  judged: ChatJudgeResult | null;
  /** One answer after the other. */
  seconds: number;
}

const LIST = 20;

/** Tables that the evaluator has not brought up to date yet are without it. */
export const CODE = "to_jsonb(e)->>'code'";
const EVALUATION = `e.id,e.kind,e.name,e.started_by AS "startedBy",e.created_at AS "createdAt",e.model,
  e.person,e.judge,e.tries,e.revision,${CODE} AS code,c."lastAt",c.lost,
  CASE WHEN c.waiting=0 AND c.running=0 THEN 'finished'
    WHEN e.stopped_at IS NOT NULL AND c.running=0 THEN 'stopped' ELSE 'running' END AS state,
  e.stopped_because AS stopped,e.held_until>now() AS held`;
const EVALUATIONS = `evaluations e CROSS JOIN LATERAL (
  SELECT max(t.finished_at) AS "lastAt",
    count(*) FILTER (WHERE t.status='queued' OR t.status='running' AND t.lease_until<=now()) AS waiting,
    count(*) FILTER (WHERE t.status='running' AND t.lease_until>now()) AS running,
    coalesce(sum(t.lost_tokens),0)::float8 AS lost
  FROM trials t WHERE t.evaluation_id=e.id) c`;

/** `held`: whether the terminal that has it to itself is still there. Null: no terminal has. */
type Found = Omit<ChatEvaluation, "use"> & { held: boolean | null };

function described(
  { held, ...found }: Found,
  trials: ChatTrial[],
  works: boolean,
  before?: ReadonlySet<string>,
) {
  const evaluation = { ...asItIs(found, held ?? works), use: useOf(trials) };
  const over = trials.filter(({ status }) => status === "done" || status === "failed").length;
  const progress = { done: over, of: trials.length };
  if (found.kind === "judges")
    return {
      ...evaluation,
      trials: progress,
      rows: [],
      short: null,
      long: null,
      judged: judgedOf(trials),
    };
  const rows = rowsOf(trials, found.tries, before);
  const [short, long] = [rows.filter((row) => !row.long), rows.filter((row) => row.long)];
  const tally = tallyOf(short);
  return {
    ...evaluation,
    trials: progress,
    rows,
    short: short.length ? { tests: short.length, tally, passed: passedOf(tally) } : null,
    long: long.length ? { tests: long.length, score: chatScoreOf(longOnes(trials)) } : null,
    judged: null,
  };
}

/** Those that go on, apart from the others, which come in pages. */
export interface ChatEvaluationList extends Listed<ChatEvaluationRow> {
  /** The one that began first is first. */
  active: ChatEvaluationRow[];
}

/** `works`: whether the process of the admin app holds test chats now. */
export function listChatEvaluations(
  database: Database,
  { skip, works }: { skip: number; works: boolean },
): Promise<ChatEvaluationList> {
  return database.read("evaluator", async (db) => {
    if (!(await hasTables(db))) return { active: [], total: 0, rows: [] };
    const all = `(SELECT ${EVALUATION} FROM ${EVALUATIONS}) e`;
    // A terminal holds its own, so those go on without the admin app as well.
    const goesOn = "(state='running' AND coalesce(held,$1::boolean))";
    const active = await db.query<Found>(
      `SELECT * FROM ${all} WHERE ${goesOn} ORDER BY "createdAt",id`,
      [works],
    );
    const past = await db.query<Found & { total: number }>(
      `SELECT *,count(*) OVER ()::int AS total FROM ${all} WHERE NOT ${goesOn}
       ORDER BY "createdAt" DESC,id LIMIT ${LIST} OFFSET $2`,
      [works, skip],
    );
    const ids = [...active.rows, ...past.rows].map(({ id }) => id);
    const trials = grouped(
      await trialsWhere(db, "e.id=ANY($1::uuid[])", [ids]),
      ({ evaluation }) => evaluation,
    );
    const row = (found: Found): ChatEvaluationRow => {
      const { rows: _, judged, ...rest } = described(found, trials.get(found.id) ?? [], works);
      if (!judged) return { ...rest, judged: null };
      const { rows: __, ...result } = judged;
      return { ...rest, judged: result };
    };
    return {
      active: active.rows.map(row),
      total: past.rows[0]?.total ?? 0,
      rows: past.rows.map(({ total: _, ...found }) => row(found)),
    };
  });
}

/**
 * The short chats that worked when they were last held with this model before this evaluation. One
 * that asks for something else since then says nothing about the app.
 */
async function workedBefore(
  db: Query,
  { id, model, createdAt }: Pick<ChatEvaluation, "id" | "model" | "createdAt">,
): Promise<Set<string>> {
  const { rows } = await db.query<{ test: string }>(
    `SELECT test FROM (
       SELECT DISTINCT ON (t.test) t.test,(array_agg(t.version ORDER BY t.repeat DESC))[1] AS version,
         2*count(*) FILTER (WHERE t.result='passed')>count(*) AND NOT bool_or(t.breach) AS worked
       FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
       WHERE e.id<>$1 AND e.kind='chats' AND e.model=$2 AND e.created_at<$3 AND t.status='done'
         AND t.roles IS NULL
       GROUP BY t.test,e.id ORDER BY t.test,e.created_at DESC) last
     WHERE worked AND EXISTS (SELECT FROM trials own WHERE own.evaluation_id=$1
       AND own.test=last.test AND own.version=last.version)`,
    [id, model, createdAt],
  );
  return new Set(rows.map(({ test }) => test));
}

/** One evaluation with all of its trials, for whoever wants to say something about it. */
export async function evaluationIn(
  db: Query,
  { id, works }: { id: string; works: boolean },
): Promise<{ evaluation: ChatEvaluationDetail; trials: ChatTrial[] }> {
  const { rows } = await db.query<Found>(`SELECT ${EVALUATION} FROM ${EVALUATIONS} WHERE e.id=$1`, [
    id,
  ]);
  const [found] = rows;
  if (!found) throw new NotFound(GONE);
  const trials = await trialsWhere(db, "e.id=$1", [id]);
  return {
    trials,
    evaluation: {
      ...described(found, trials, works, await workedBefore(db, found)),
      tools: toolsOf(trials),
      seconds: sum(trials.map(({ seconds }) => seconds ?? 0)),
    },
  };
}

/** An evaluation with what goes on in it right now. */
export interface WatchedChatEvaluation extends ChatEvaluationDetail {
  live: ChatLive[];
}

export const describeChatEvaluation = (
  database: Database,
  which: { id: string; works: boolean },
): Promise<WatchedChatEvaluation> =>
  database.read("evaluator", async (db) => ({
    ...(await evaluationIn(db, which)).evaluation,
    live: await liveIn(db, which.id),
  }));

/** The evaluations of the chats: how each is doing and what came out, and how to start one. */

import {
  AREAS,
  isLong,
  NEEDS,
  PAIRS,
  QUALITIES,
  requirementsOf,
  TEST_CHATS,
  versionOf,
  type Need,
  type Quality,
} from "@af/chat-cases";
import { LEASE_SECONDS } from "@af/core";
import { z } from "zod";
import type { Database, Query } from "../database";
import { grouped, sum } from "../evaluations/score";
import { NotFound, Refused, type Listed } from "../http";
import { judgedOf, type ChatJudgeResult } from "./judges";
import { liveIn, type ChatLive } from "./moments";
import {
  longOnes,
  passedOf,
  rowsOf,
  shortOnes,
  tallyOf,
  toolsOf,
  type ChatArea,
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

/** `running`: some run or wait for a place. `stopped`: some are left that nobody runs. */
export type ChatEvaluationState = "running" | "stopped" | "finished";
/** Why no test chat of it starts any more. `closed`: whatever ran it has ended. */
export type ChatStop = "person" | "limit" | "key" | "closed";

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
  state: ChatEvaluationState;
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

/** What can be tested. */
export interface TestInfo {
  id: string;
  title: string;
  area: ChatArea;
  long: boolean;
  /** What the machine needs for it. */
  needs: string[];
  /** What the test itself looks at, in words. */
  checks: string[];
  /** Only of a long one. */
  talk: {
    person: string;
    knows: string[];
    topics: { text: string; says: string | null }[];
    judged: { text: string; quality: string }[];
  } | null;
  /** What it took the last times, on average. Null: nobody has held it yet. */
  use: ChatUse | null;
}

export interface ChatSetup extends ChatModels {
  areas: { id: ChatArea; name: string }[];
  qualities: { id: Quality; name: string }[];
  tests: TestInfo[];
  /** Chats whose grade is known, two of each pair. */
  labelled: number;
  /** What a judge takes for one of those. */
  judging: ChatUse | null;
  /** Who played the person and graded last, which makes the next one comparable. */
  last: Pick<ChatRoles, "person" | "judge"> | null;
}

/** The models that people can choose in a chat. */
export interface ChatModels {
  available: string[];
  /** The one that chats begin with. */
  usual: string;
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

/** Without anybody who holds its test chats, an evaluation that has some left does not go on. */
const asItIs = ({ held, ...one }: Found, works: boolean): Omit<ChatEvaluation, "use"> =>
  (held ?? works) || one.state !== "running"
    ? one
    : { ...one, state: "stopped", stopped: one.stopped ?? "closed" };

function described(
  found: Found,
  trials: ChatTrial[],
  works: boolean,
  before?: ReadonlySet<string>,
) {
  const evaluation = { ...asItIs(found, works), use: useOf(trials) };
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

/** The mean of what several trials used. */
function usual(trials: ChatTrial[]): ChatUse | null {
  if (!trials.length) return null;
  const mean = (value: number) => Math.round(value / trials.length);
  const all = useOf(trials);
  const each = ({ input, output, cached }: ChatUse["agent"]) => ({
    input: mean(input),
    output: mean(output),
    cached: mean(cached),
  });
  return { agent: each(all.agent), person: each(all.person), judge: each(all.judge) };
}

/** What there is to choose from, with what each test chat took the last times. */
export function chatSetup(database: Database, models: ChatModels): Promise<ChatSetup> {
  return database.read("evaluator", async (db) => {
    const there = await hasTables(db);
    const recent = there
      ? await trialsWhere(
          db,
          `t.status='done' AND t.evaluation_id IN
             (SELECT id FROM evaluations ORDER BY created_at DESC LIMIT 10)`,
        )
      : [];
    const { rows } = there
      ? await db.query<Pick<ChatRoles, "person" | "judge">>(
          `SELECT person,judge FROM evaluations WHERE kind='chats' AND judge IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
        )
      : { rows: [] };
    const held = grouped(recent, ({ test }) => test);
    return {
      available: [...new Set([models.usual, ...models.available])],
      usual: models.usual,
      areas: Object.entries(AREAS).map(([id, name]) => ({ id: id as ChatArea, name })),
      qualities: Object.entries(QUALITIES).map(([id, name]) => ({ id: id as Quality, name })),
      tests: TEST_CHATS.map((test): TestInfo => {
        const { id, title, area, needs = [], checks, talk } = test;
        const version = versionOf(test);
        return {
          id,
          title,
          area,
          long: isLong(test),
          needs: needs.map((need: Need) => NEEDS[need]),
          checks: checks.map(({ text }) => text),
          talk: talk
            ? {
                person: talk.person,
                knows: talk.knows,
                topics: talk.topics.map((topic) =>
                  "wants" in topic
                    ? { text: topic.wants, says: topic.says ?? null }
                    : { text: "They approve the plan with its button.", says: null },
                ),
                judged: requirementsOf(talk).map(({ text, quality }) => ({
                  text,
                  quality: QUALITIES[quality],
                })),
              }
            : null,
          use: usual((held.get(id) ?? []).filter((trial) => trial.version === version)),
        };
      }),
      labelled: 2 * PAIRS.length,
      judging: usual(recent.filter(({ test }) => test.includes("/"))),
      last: rows[0] ?? null,
    };
  });
}

const model = z.string().min(1).max(200);
const base = { name: z.string().trim().max(120), tries: z.int().min(1).max(5) };
export const NEW_CHAT_EVALUATION = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("chats"),
    model,
    /** Both are needed as soon as there is a long chat. */
    person: model.nullable(),
    judge: model.nullable(),
    tests: z.array(z.string().min(1).max(100)).min(1).max(500),
  }),
  z.strictObject({ ...base, kind: z.literal("judges"), judge: model }),
]);
export type NewChatEvaluation = z.output<typeof NEW_CHAT_EVALUATION>;

const GONE = "There is no such evaluation. Somebody may have deleted it.";

/**
 * Adds an evaluation with all tries of each test chat. A short one gets more of them if it misses.
 * Everything is held once before anything is held again.
 * `held`: for a terminal, which has it to itself for as long as it shows that it is there.
 */
export function createChatEvaluation(
  database: Database,
  input: NewChatEvaluation,
  {
    by,
    available,
    works,
    held = false,
  }: { by: string | null; available: string[]; works: boolean; held?: boolean },
): Promise<{ id: string }> {
  const chats = input.kind === "chats" ? input : null;
  const wanted = new Set(chats?.tests);
  const known = TEST_CHATS.filter(({ id }) => wanted.has(id));
  if (known.length < wanted.size)
    throw new Refused("One of these test chats is not there any more. Open the form again.");
  const long = known.some(isLong);
  if (long && !(chats?.person && chats.judge))
    throw new Refused("Long chats need a model that plays the person and one that grades.");
  const roles: ChatRoles = {
    model: chats?.model ?? null,
    person: long ? chats!.person : null,
    judge: long || !chats ? input.judge : null,
  };
  for (const one of Object.values(roles) as (string | null)[])
    if (one && !available.includes(one)) throw new Refused(`${one} is not one of the models here.`);
  const tests = chats
    ? known.map(({ id }) => id)
    : PAIRS.flatMap(({ id }) => [`${id}/good`, `${id}/bad`]);
  return database.change("evaluator", async (db) => {
    if (!works && !held) await leave(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO evaluations(kind,name,started_by,model,person,judge,tries,held_until)
       VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(secs => $8)) RETURNING id`,
      [
        input.kind,
        input.name,
        by,
        roles.model,
        roles.person,
        roles.judge,
        input.tries,
        held ? LEASE_SECONDS : null,
      ],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(evaluation_id,position,test,repeat)
       SELECT $1::uuid,row_number() OVER (ORDER BY r.repeat,t.n)-1,t.test,r.repeat
       FROM unnest($2::text[]) WITH ORDINALITY AS t(test,n),generate_series(1,$3::int) AS r(repeat)`,
      [id, tests, input.tries],
    );
    return { id };
  });
}

/** What was left when the process of the admin app ended waits until somebody continues it. */
const leave = (db: Query) =>
  db.query(
    `UPDATE evaluations e SET stopped_at=now(),stopped_because='closed'
     WHERE stopped_at IS NULL AND held_until IS NULL AND EXISTS
       (SELECT FROM trials t WHERE t.evaluation_id=e.id AND t.status IN ('queued','running'))`,
  );

/** Its state, for whoever is about to change it. */
async function locked(db: Query, id: string) {
  await db.query("SELECT FROM evaluations WHERE id=$1 FOR UPDATE", [id]);
  const { rows } = await db.query<Found>(`SELECT ${EVALUATION} FROM ${EVALUATIONS} WHERE e.id=$1`, [
    id,
  ]);
  if (!rows[0]) throw new NotFound(GONE);
  return rows[0];
}

/** Starts no more of its test chats. Those that run end within half a minute, and wait again. */
export const stopChatEvaluation = (database: Database, id: string): Promise<void> =>
  database.change("evaluator", async (db) => {
    const { state } = await locked(db, id);
    if (state === "finished") throw new Refused("It has finished in the meantime.");
    await db.query(
      `UPDATE evaluations SET stopped_because='person',stopped_at=coalesce(stopped_at,now())
       WHERE id=$1`,
      [id],
    );
  });

/** Holds what is left of it here, and once more what came to nothing. */
export const continueChatEvaluation = (
  database: Database,
  id: string,
  { works }: { works: boolean },
): Promise<void> =>
  database.change("evaluator", async (db) => {
    if (!works) await leave(db);
    await locked(db, id);
    const { rowCount } = await db.query(
      `UPDATE trials SET status='queued',attempts=0,reason=NULL,due_at=now(),finished_at=NULL
       WHERE evaluation_id=$1 AND status IN ('queued','failed')`,
      [id],
    );
    if (!rowCount) throw new Refused("Nothing of it is left to run.");
    await db.query(
      "UPDATE evaluations SET stopped_because=NULL,stopped_at=NULL,held_until=NULL WHERE id=$1",
      [id],
    );
  });

export const deleteChatEvaluation = (database: Database, id: string): Promise<void> =>
  database.change("evaluator", async (db) => {
    await locked(db, id);
    await db.query("DELETE FROM evaluations WHERE id=$1", [id]);
  });

/** The short and the long ones of an evaluation apart. */
export const partsOf = (trials: ChatTrial[]) => ({
  short: shortOnes(trials),
  long: longOnes(trials),
});

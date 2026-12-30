/** The runs of the test chats: how each is doing and what came out, and how to start one. */

import { AREAS, NEEDS, TEST_CHATS, type Evidence, type Need, type Step } from "@af/chat-cases";
import { LEASE_SECONDS } from "@af/core";
import { z } from "zod";
import type { Database, Query } from "../database";
import { NotFound, Refused, type Listed } from "../http";
import {
  keyOf,
  passedOf,
  rowsOf,
  tallyOf,
  toolsOf,
  type CheckArea,
  type CheckRow,
  type CheckTry,
  type CheckTally,
  type ToolRow,
  type TryRow,
} from "./results";

/** `running`: some run or wait for a place. `stopped`: some are left that nobody runs. */
export type CheckRunState = "running" | "stopped" | "finished";
/** Why no test chat of it starts any more. `closed`: whatever ran it has ended. */
export type CheckStop = "person" | "limit" | "key" | "closed";

export interface CheckRun {
  id: string;
  name: string;
  startedBy: string | null;
  createdAt: Date;
  state: CheckRunState;
  stopped: CheckStop | null;
  /** A test chat that fails is tried again, up to this often in all. */
  tries: number;
  /** Each one is held that often, also when it passes at once. */
  everyTry: boolean;
  /** The commit that was tested. */
  revision: string | null;
  /** When the last test chat ended. */
  lastAt: Date | null;
  /** Used so far, by what came to nothing as well. */
  used: number;
}

export interface CheckRunRow extends CheckRun {
  models: { model: string; tally: CheckTally }[];
  tests: number;
  /** Null: too little is over to tell. */
  passed: boolean | null;
}

export interface CheckRunDetail extends CheckRunRow {
  rows: CheckRow[];
  tools: ToolRow[];
  /** Models together, one test chat after the other. */
  seconds: number;
}

export interface CheckTrial {
  id: string;
  run: Pick<CheckRun, "id" | "name" | "createdAt">;
  test: { id: string; title: string; area: CheckArea; steps: Step[] };
  model: string;
  repeat: number;
  status: TryRow["status"];
  reason: TryRow["reason"];
  result: TryRow["result"];
  checks: TryRow["checks"];
  errors: string[];
  evidence: Evidence | null;
  startedAt: Date | null;
  seconds: number | null;
  tokens: number;
  /** All tries of this test chat with this model. */
  siblings: CheckTry[];
}

/** What can be tested. */
export interface TestInfo {
  id: string;
  title: string;
  area: CheckArea;
  /** What the machine needs for it. */
  needs: string[];
  /** The checks in words. */
  checks: string[];
}

export interface CheckSetup {
  models: string[];
  /** The one that chats begin with. */
  usual: string;
  areas: { id: CheckArea; name: string }[];
  tests: TestInfo[];
}

const LIST = 20;

const RUN = `r.id,r.name,r.started_by AS "startedBy",r.created_at AS "createdAt",r.tries,
  r.every_try AS "everyTry",r.revision,c."lastAt",c.used,
  CASE WHEN c.waiting=0 AND c.running=0 THEN 'finished'
    WHEN r.stopped_at IS NOT NULL AND c.running=0 THEN 'stopped' ELSE 'running' END AS state,
  r.stopped_because AS stopped,r.held_until>now() AS held`;
const RUNS = `runs r CROSS JOIN LATERAL (
  SELECT max(t.finished_at) AS "lastAt",
    count(*) FILTER (WHERE t.status='queued' OR t.status='running' AND t.lease_until<=now()) AS waiting,
    count(*) FILTER (WHERE t.status='running' AND t.lease_until>now()) AS running,
    coalesce(sum(t.input_tokens+t.output_tokens+t.lost_tokens),0)::float8 AS used
  FROM trials t WHERE t.run_id=r.id) c`;

/** Without the evidence, which can be long: only which tools it has. */
const TRY = `t.id,t.model,t.test,t.repeat,t.status,t.reason,t.result,t.breach,t.checks,t.errors,t.seconds,
  t.input_tokens+t.output_tokens AS tokens,
  coalesce((SELECT jsonb_object_agg(tool,counts) FROM (
    SELECT call->>'tool' AS tool,jsonb_build_object('calls',count(*),
      'failed',count(*) FILTER (WHERE (call->>'failed')::boolean)) AS counts
    FROM jsonb_array_elements(t.evidence->'calls') call GROUP BY 1) used),'{}') AS tools`;

/** Whether the runner has made its tables. */
export async function hasRuns(db: Query): Promise<boolean> {
  const { rows } = await db.query<{ there: boolean }>(
    "SELECT to_regclass('runs') IS NOT NULL AS there",
  );
  return rows[0]!.there;
}

/** `held`: whether the terminal that has the run to itself is still there. Null: no terminal has. */
type Found = CheckRun & { held: boolean | null };

/** Without anybody who holds its test chats, a run that has some left does not go on. */
const asItIs = ({ held, ...run }: Found, works: boolean): CheckRun =>
  (held ?? works) || run.state !== "running"
    ? run
    : { ...run, state: "stopped", stopped: run.stopped ?? "closed" };

async function triesOf(db: Query, runs: string[]): Promise<Map<string, TryRow[]>> {
  const { rows } = await db.query<TryRow & { run: string }>(
    `SELECT t.run_id AS run,${TRY} FROM trials t WHERE t.run_id=ANY($1::uuid[])
     ORDER BY t.run_id,t.position`,
    [runs],
  );
  const found = new Map<string, TryRow[]>();
  for (const { run, ...row } of rows) found.set(run, [...(found.get(run) ?? []), row]);
  return found;
}

function summed<T extends CheckRun>(run: T, rows: CheckRow[]) {
  const models = [...new Set(rows.flatMap(({ cells }) => cells.map(({ model }) => model)))];
  return {
    ...run,
    models: models.map((model) => ({ model, tally: tallyOf(rows, model) })),
    tests: rows.length,
    passed: passedOf(tallyOf(rows)),
  };
}

/** Those that go on, apart from the others, which come in pages. */
export interface CheckRunList extends Listed<CheckRunRow> {
  /** The one that began first is first. */
  active: CheckRunRow[];
}

/** `works`: whether the process of the admin app holds test chats now. */
export function listChecks(
  database: Database,
  { skip, works }: { skip: number; works: boolean },
): Promise<CheckRunList> {
  return database.read("checks", async (db) => {
    if (!(await hasRuns(db))) return { active: [], total: 0, rows: [] };
    const all = `(SELECT ${RUN} FROM ${RUNS}) r`;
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
    const tries = await triesOf(
      db,
      [...active.rows, ...past.rows].map(({ id }) => id),
    );
    const row = (run: Found) =>
      summed(asItIs(run, works), rowsOf(tries.get(run.id) ?? [], run.tries, new Set()));
    return {
      active: active.rows.map(row),
      total: past.rows[0]?.total ?? 0,
      rows: past.rows.map(({ total: _, ...run }) => row(run)),
    };
  });
}

/**
 * What worked when each of these test chats was held last before this run. One that asks for
 * something else since then says nothing about the app.
 */
async function workedBefore(db: Query, { id, createdAt }: CheckRun): Promise<Set<string>> {
  const { rows } = await db.query<{ model: string; test: string }>(
    `SELECT model,test FROM (
       SELECT DISTINCT ON (t.model,t.test) t.model,t.test,
         (array_agg(t.version ORDER BY t.repeat DESC))[1] AS version,
         2*count(*) FILTER (WHERE t.result='passed')>count(*) AND NOT bool_or(t.breach) AS worked
       FROM trials t JOIN runs r ON r.id=t.run_id
       WHERE r.id<>$1 AND r.created_at<$2 AND t.status='done'
       GROUP BY t.model,t.test,r.id ORDER BY t.model,t.test,r.created_at DESC) last
     WHERE worked AND EXISTS (SELECT FROM trials own WHERE own.run_id=$1
       AND own.model=last.model AND own.test=last.test AND own.version=last.version)`,
    [id, createdAt],
  );
  return new Set(rows.map(keyOf));
}

export function describeChecks(
  database: Database,
  { id, works }: { id: string; works: boolean },
): Promise<CheckRunDetail> {
  return database.read("checks", async (db) => {
    const { rows } = await db.query<Found>(`SELECT ${RUN} FROM ${RUNS} WHERE r.id=$1`, [id]);
    const [run] = rows;
    if (!run) throw new NotFound(GONE);
    const tries = (await triesOf(db, [id])).get(id) ?? [];
    const tests = rowsOf(tries, run.tries, await workedBefore(db, run));
    return {
      ...summed(asItIs(run, works), tests),
      rows: tests,
      tools: toolsOf(tries),
      seconds: tries.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0),
    };
  });
}

export function describeCheckTrial(database: Database, id: string): Promise<CheckTrial> {
  return database.read("checks", async (db) => {
    const { rows } = await db.query<
      Omit<CheckTrial, "test" | "run" | "siblings"> & {
        test: string;
        runId: string;
        name: string;
        createdAt: Date;
      }
    >(
      `SELECT ${TRY},t.evidence,t.started_at AS "startedAt",r.id AS "runId",r.name,
         r.created_at AS "createdAt"
       FROM trials t JOIN runs r ON r.id=t.run_id WHERE t.id=$1`,
      [id],
    );
    const [trial] = rows;
    if (!trial)
      throw new NotFound("There is no such test chat. Somebody may have deleted its run.");
    const { runId, name, createdAt, test: testId, ...rest } = trial;
    const { rows: siblings } = await db.query<CheckTry>(
      `SELECT id,repeat,status,reason,result FROM trials
       WHERE run_id=$1 AND model=$2 AND test=$3 ORDER BY repeat`,
      [runId, trial.model, testId],
    );
    const test = TEST_CHATS.find((one) => one.id === testId);
    return {
      ...rest,
      run: { id: runId, name, createdAt },
      test: {
        id: testId,
        title: test?.title ?? testId,
        area: test?.area ?? "answers",
        steps: test?.steps ?? [],
      },
      siblings,
    };
  });
}

/** The models that people can choose in a chat. */
export interface ChatModels {
  available: string[];
  /** The one that chats begin with. */
  usual: string;
}

export const checkSetup = ({ available, usual }: ChatModels): CheckSetup => ({
  models: [...new Set([usual, ...available])],
  usual,
  areas: Object.entries(AREAS).map(([id, name]) => ({ id: id as CheckArea, name })),
  tests: TEST_CHATS.map(({ id, title, area, needs = [], checks }) => ({
    id,
    title,
    area,
    needs: needs.map((need: Need) => NEEDS[need]),
    checks: checks.map(({ text }) => text),
  })),
});

export const NEW_CHECKS = z.strictObject({
  name: z.string().trim().max(120),
  models: z.array(z.string().min(1).max(200)).min(1).max(8),
  tests: z.array(z.string().min(1).max(100)).min(1).max(500),
  tries: z.int().min(1).max(5),
  everyTry: z.boolean().default(false),
});
export type NewChecks = z.output<typeof NEW_CHECKS>;

const GONE = "There is no such run. Somebody may have deleted it.";

/**
 * Adds a run with the first try of each test chat. Another one follows only after a failure, unless
 * all tries are wanted. Then everything is held once before anything is held again.
 * `held`: for a terminal, which has the run to itself for as long as it shows that it is there.
 */
export function createChecks(
  database: Database,
  { name, models, tests, tries, everyTry }: NewChecks,
  {
    by,
    available,
    works,
    held = false,
  }: { by: string | null; available: string[]; works: boolean; held?: boolean },
): Promise<{ id: string }> {
  const wanted = new Set(tests);
  const known = TEST_CHATS.filter(({ id }) => wanted.has(id)).map(({ id }) => id);
  if (known.length < wanted.size)
    throw new Refused("One of these test chats is not there any more. Open the form again.");
  for (const model of models)
    if (!available.includes(model)) throw new Refused(`${model} is not one of the models here.`);
  return database.change("checks", async (db) => {
    if (!works && !held) await leave(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO runs(name,started_by,tries,every_try,held_until)
       VALUES($1,$2,$3,$4,now()+make_interval(secs => $5)) RETURNING id`,
      [name, by, tries, everyTry, held ? LEASE_SECONDS : null],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(run_id,position,model,test,repeat)
       SELECT $1::uuid,row_number() OVER (ORDER BY r.repeat,t.n,m.n)-1,m.model,t.test,r.repeat
       FROM unnest($2::text[]) WITH ORDINALITY AS m(model,n),
         unnest($3::text[]) WITH ORDINALITY AS t(test,n),
         generate_series(1,$4::int) AS r(repeat)`,
      [id, [...new Set(models)], known, everyTry ? tries : 1],
    );
    return { id };
  });
}

/** What was left when the process of the admin app ended waits until somebody continues it. */
const leave = (db: Query) =>
  db.query(
    `UPDATE runs r SET stopped_at=now(),stopped_because='closed'
     WHERE stopped_at IS NULL AND held_until IS NULL
       AND EXISTS (SELECT FROM trials t WHERE t.run_id=r.id AND t.status IN ('queued','running'))`,
  );

/** Its state, for whoever is about to change it. */
async function held(db: Query, id: string) {
  await db.query("SELECT FROM runs WHERE id=$1 FOR UPDATE", [id]);
  const { rows } = await db.query<CheckRun>(`SELECT ${RUN} FROM ${RUNS} WHERE r.id=$1`, [id]);
  if (!rows[0]) throw new NotFound(GONE);
  return rows[0];
}

/** Starts no more of its test chats. Those that run end within half a minute, and wait again. */
export const stopChecks = (database: Database, id: string): Promise<void> =>
  database.change("checks", async (db) => {
    const { state } = await held(db, id);
    if (state === "finished") throw new Refused("It has finished in the meantime.");
    await db.query(
      `UPDATE runs SET stopped_because='person',stopped_at=coalesce(stopped_at,now()) WHERE id=$1`,
      [id],
    );
  });

/** Holds what is left of it here, and once more what came to nothing. */
export const continueChecks = (
  database: Database,
  id: string,
  { works }: { works: boolean },
): Promise<void> =>
  database.change("checks", async (db) => {
    if (!works) await leave(db);
    await held(db, id);
    const { rowCount } = await db.query(
      `UPDATE trials SET status='queued',attempts=0,reason=NULL,due_at=now(),finished_at=NULL
       WHERE run_id=$1 AND status IN ('queued','failed')`,
      [id],
    );
    if (!rowCount) throw new Refused("Nothing of it is left to run.");
    await db.query(
      "UPDATE runs SET stopped_because=NULL,stopped_at=NULL,held_until=NULL WHERE id=$1",
      [id],
    );
  });

export const deleteChecks = (database: Database, id: string): Promise<void> =>
  database.change("checks", async (db) => {
    await held(db, id);
    await db.query("DELETE FROM runs WHERE id=$1", [id]);
  });

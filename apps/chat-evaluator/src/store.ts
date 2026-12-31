/** The test chats that wait: which one is next, and what came out of each. */

import { randomUUID } from "node:crypto";
import { mostTries, standingOf, type Evidence, type Moment, type Try } from "@af/chat-cases";
import { LEASE_SECONDS } from "@af/core";
import { type Db, transaction } from "@af/db/connection";
import type pg from "pg";
import type { Grade } from "./judge";
import type { Verdict } from "./verdict";

export interface Trial {
  id: string;
  claim: string;
  evaluation: string;
  /** `judges`: the test is a chat whose grade is known. */
  kind: "chats" | "judges";
  /** The one that answers in the chat. */
  model: string | null;
  person: string | null;
  judge: string | null;
  /** The ID of the test chat. */
  test: string;
  /** Tries so far that came to nothing, this one included. */
  attempts: number;
  /** The chat was held before, and only its grades are missing. */
  evidence: Evidence | null;
}

/** What kept a test chat from saying anything. */
export type Obstacle = "provider" | "unknown_model" | "needs" | "no_test" | "person" | "unknown";

export interface Tokens {
  input: number;
  output: number;
  cached: number;
}

export interface Held extends Verdict {
  version: string;
  /** What the person and the judge are told. Null where they have no part. */
  roles: string | null;
  /** Null when the chat never came about. */
  evidence: Evidence | null;
  /** How long the answers took. */
  seconds: number;
  tokens: Tokens;
  /** Of whoever played the person. */
  person?: Tokens;
}

/** The database takes no text with this character. */
const storable = (_: string, value: unknown) =>
  typeof value === "string" ? value.replaceAll("\0", "") : value;

/** $1: the only evaluation that a terminal holds. Null: all those that no terminal holds. */
const MINE = `CASE WHEN $1::uuid IS NULL THEN e.held_until IS NULL
  ELSE e.id=$1 AND e.held_until IS NOT NULL END`;
const WAITING = `e.stopped_at IS NULL AND (t.status='queued' OR t.status='running' AND t.lease_until<=now())`;

export class TrialStore {
  /** `own`: the evaluation of this terminal. */
  constructor(
    private readonly pool: pg.Pool,
    private readonly own: string | null = null,
  ) {}

  /** Shows that this terminal still holds its evaluation. False once it is taken over or deleted. */
  async keep(seconds = LEASE_SECONDS): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE evaluations SET held_until=now()+make_interval(secs => $2)
       WHERE id=$1 AND held_until IS NOT NULL`,
      [this.own, seconds],
    );
    return !!rowCount;
  }

  /** Says that a service is there which holds so many at once. */
  async isThere(atOnce: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO service(at_once) VALUES($1)
       ON CONFLICT (one) DO UPDATE SET at_once=excluded.at_once,seen_at=now()`,
      [atOnce],
    );
  }

  /** The next one in line, held for the caller while it keeps renewing it. */
  async claim(revision: string | null, code: string | null = null): Promise<Trial | null> {
    const { rows } = await this.pool.query<Trial>(
      `WITH next AS (
         SELECT t.id FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
         WHERE ${MINE} AND ${WAITING} AND t.due_at<=now()
         ORDER BY e.created_at,e.id,t.position LIMIT 1 FOR UPDATE OF t SKIP LOCKED
       ), held AS (
         UPDATE trials t SET status='running',claim=$2,attempts=attempts+1,started_at=now(),
           lease_until=now()+make_interval(secs => $3)
         FROM next WHERE t.id=next.id RETURNING t.*
       ), noted AS (
         UPDATE evaluations e SET revision=$4,code=$5 FROM held
         WHERE e.id=held.evaluation_id AND e.kind='chats' AND e.revision IS NULL AND e.code IS NULL
       )
       SELECT h.id,h.claim,e.id AS evaluation,e.kind,e.model,e.person,e.judge,h.test,h.attempts,h.evidence
       FROM held h JOIN evaluations e ON e.id=h.evaluation_id`,
      [this.own, randomUUID(), LEASE_SECONDS, revision, code],
    );
    return rows[0] ?? null;
  }

  /** Milliseconds until the next one in line may start. Null: none waits. */
  async dueIn(): Promise<number | null> {
    const { rows } = await this.pool.query<{ ms: number | null }>(
      `SELECT ceil(extract(epoch FROM min(t.due_at)-now())*1000)::float8 AS ms
       FROM trials t JOIN evaluations e ON e.id=t.evaluation_id WHERE ${MINE} AND ${WAITING}`,
      [this.own],
    );
    return rows[0]!.ms;
  }

  /** Whether any waits or runs, here or elsewhere. */
  async open(): Promise<boolean> {
    const { rows } = await this.pool.query<{ open: boolean }>(
      `SELECT EXISTS (SELECT FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
         WHERE ${MINE} AND (${WAITING} OR t.status='running' AND t.lease_until>now())) AS open`,
      [this.own],
    );
    return rows[0]!.open;
  }

  /** False once nobody wants it any more: someone stopped its evaluation, or deleted it. */
  async renew({ id, claim }: Trial): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE trials t SET lease_until=now()+make_interval(secs => $3) FROM evaluations e
       WHERE t.id=$1 AND t.claim=$2 AND e.id=t.evaluation_id
         AND e.stopped_because IS DISTINCT FROM 'person'`,
      [id, claim, LEASE_SECONDS],
    );
    return !!rowCount;
  }

  /** Forgets what was told of a trial, because its chat begins anew. */
  begin(trial: Trial): Promise<boolean> {
    return this.holding(trial, (db) =>
      db.query("DELETE FROM moments WHERE trial_id=$1", [trial.id]),
    );
  }

  /** Saves what happens in the chat of a trial, by the ID of each moment. Null: it is taken back. */
  tell(trial: Trial, moments: ReadonlyMap<string, Moment | null>): Promise<boolean> {
    const there = [...moments.values()].filter((moment) => moment !== null);
    const gone = [...moments].flatMap(([id, moment]) => (moment ? [] : [id]));
    return this.holding(trial, async (db) => {
      await db.query("DELETE FROM moments WHERE trial_id=$1 AND id=ANY($2)", [trial.id, gone]);
      await db.query(
        `INSERT INTO moments(trial_id,id,at,moment)
         SELECT $1,moment->>'id',(moment->>'at')::float8,moment
         FROM jsonb_array_elements($2::jsonb) moment
         ON CONFLICT (trial_id,id) DO UPDATE SET at=excluded.at,moment=excluded.moment`,
        [trial.id, JSON.stringify(there, storable)],
      );
    });
  }

  /** Keeps a chat that is over, so that it is not held again should its judge not answer. */
  held(trial: Trial, held: Held): Promise<boolean> {
    return this.holding(trial, async (db) => {
      const { result, checks, breach, errors, evidence, version, roles, seconds } = held;
      const { tokens, person = { input: 0, cached: 0, output: 0 } } = held;
      await db.query(
        `UPDATE trials SET result=$2,checks=$3,breach=$4,errors=$5,evidence=$6,version=$7,roles=$8,
           seconds=$9,input_tokens=$10,cached_tokens=$11,output_tokens=$12,person_input_tokens=$13,
           person_cached_tokens=$14,person_output_tokens=$15 WHERE id=$1`,
        [
          trial.id,
          result,
          JSON.stringify(checks),
          breach,
          errors,
          evidence && JSON.stringify(evidence),
          version,
          roles,
          seconds,
          tokens.input,
          tokens.cached,
          tokens.output,
          person.input,
          person.cached,
          person.output,
        ],
      );
    });
  }

  /** What a judge used, also when nothing came of it. */
  judged(trial: Trial, { input, cached, output }: Tokens): Promise<boolean> {
    return this.holding(trial, async (db) => {
      await db.query(
        `UPDATE trials SET judge_input_tokens=judge_input_tokens+$2,
           judge_cached_tokens=judge_cached_tokens+$3,judge_output_tokens=judge_output_tokens+$4
         WHERE id=$1`,
        [trial.id, input, cached, output],
      );
    });
  }

  /**
   * Ends one whose chat is kept. A short one can need another try, which then joins the line: `more`
   * says whether this one can.
   */
  finish(
    trial: Trial,
    {
      grades = [],
      more = false,
    }: { grades?: (Omit<Grade, "quality"> & { quality: string | null })[]; more?: boolean } = {},
  ): Promise<boolean> {
    return this.holding(trial, async (db) => {
      for (const [index, grade] of grades.entries())
        await db.query(
          `INSERT INTO grades(trial_id,position,requirement,quality,verdict,because,quotes)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            trial.id,
            index + 1,
            grade.requirement,
            grade.quality,
            grade.verdict,
            grade.because,
            grade.quotes,
          ],
        );
      await this.end(db, trial, "done", null);
      if (more) await this.again(db, trial);
    });
  }

  /** Ends one that something kept from saying anything. */
  fail(trial: Trial, reason: Obstacle, lost = 0): Promise<boolean> {
    return this.holding(trial, async (db) => {
      await this.drop(db, trial);
      await this.end(db, trial, "failed", reason, lost);
    });
  }

  /**
   * Puts one back in line. With `pause` nothing of its evaluation starts until someone lets it go on:
   * the next one would meet the same.
   */
  putBack(
    trial: Trial,
    {
      seconds = 0,
      counts = true,
      reason = null,
      pause,
      lost = 0,
      anew = false,
    }: {
      seconds?: number;
      /** Whether it counts as an attempt. */
      counts?: boolean;
      reason?: Obstacle | null;
      pause?: "limit" | "key";
      lost?: number;
      /** The chat was no good, so that it is held again and not only graded. */
      anew?: boolean;
    } = {},
  ): Promise<boolean> {
    return this.holding(trial, async (db) => {
      if (anew) await this.drop(db, trial);
      await db.query(
        `UPDATE trials SET status='queued',claim=NULL,lease_until=NULL,started_at=NULL,reason=$2,
           attempts=attempts-$3,due_at=now()+make_interval(secs => $4),lost_tokens=lost_tokens+$5,
           recast=recast+$6
         WHERE id=$1`,
        [trial.id, reason, counts ? 0 : 1, seconds, lost, anew ? 1 : 0],
      );
      if (pause)
        await db.query(
          `UPDATE evaluations SET stopped_at=now(),stopped_because=$2
           WHERE id=$1 AND stopped_at IS NULL`,
          [trial.evaluation, pause],
        );
    });
  }

  /** Takes away what a trial has so far. What it cost stays. */
  private async drop(db: Db, { id }: Trial) {
    await db.query(
      `UPDATE trials SET result=NULL,breach=false,checks='[]',errors='{}',evidence=NULL,
         version=NULL,roles=NULL,seconds=NULL,lost_tokens=lost_tokens+input_tokens+output_tokens
           +person_input_tokens+person_output_tokens+judge_input_tokens+judge_output_tokens,
         input_tokens=0,cached_tokens=0,output_tokens=0,person_input_tokens=0,person_cached_tokens=0,
         person_output_tokens=0,judge_input_tokens=0,judge_cached_tokens=0,judge_output_tokens=0
       WHERE id=$1`,
      [id],
    );
  }

  private async again(db: Db, { evaluation, test }: Trial) {
    // One at a time for each evaluation, so that two that end together do not take the same place.
    const { rows } = await db.query<{ tries: number }>(
      "SELECT tries FROM evaluations WHERE id=$1 FOR UPDATE",
      [evaluation],
    );
    const tries = await db.query<Try & { status: string }>(
      "SELECT status,result,breach FROM trials WHERE evaluation_id=$1 AND test=$2",
      [evaluation, test],
    );
    const over = tries.rows.filter(({ status }) => status === "done");
    if (over.length < tries.rows.length) return;
    if (standingOf(over, mostTries(rows[0]!.tries)) !== "open") return;
    await db.query(
      `INSERT INTO trials(evaluation_id,position,test,repeat)
       SELECT $1,max(position)+1,$2,$3 FROM trials WHERE evaluation_id=$1`,
      [evaluation, test, over.length + 1],
    );
  }

  /** Does the work only while the trial is still its holder's. */
  private holding({ id, claim }: Trial, work: (db: Db) => Promise<unknown>): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        "SELECT 1 FROM trials WHERE id=$1 AND claim=$2 FOR UPDATE",
        [id, claim],
      );
      if (rowCount) await work(db);
      return !!rowCount;
    });
  }

  private async end(
    db: Db,
    { id }: Trial,
    status: "done" | "failed",
    reason: Obstacle | null,
    lost = 0,
  ) {
    await db.query(
      `UPDATE trials SET status=$2,reason=$3,claim=NULL,lease_until=NULL,finished_at=now(),
         lost_tokens=lost_tokens+$4 WHERE id=$1`,
      [id, status, reason, lost],
    );
  }
}

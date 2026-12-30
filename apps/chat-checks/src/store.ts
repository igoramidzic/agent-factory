/** The test chats that wait: which one is next, and what came out of each. */

import { randomUUID } from "node:crypto";
import { standingOf, type Evidence, type Try } from "@af/chat-cases";
import { LEASE_SECONDS } from "@af/core";
import { type Db, transaction } from "@af/db/connection";
import type pg from "pg";
import type { Verdict } from "./verdict";

export interface Trial {
  id: string;
  claim: string;
  run: string;
  model: string;
  /** The ID of the test chat. */
  test: string;
  /** Tries so far that came to nothing, this one included. */
  attempts: number;
}

/** What kept a test chat from saying anything. */
export type Obstacle = "provider" | "unknown_model" | "needs" | "no_test" | "unknown";

export interface Work {
  seconds: number;
  tokens: { input: number; output: number; cached: number };
}

export interface Finished extends Verdict, Work {
  version: string;
  /** Null when the chat never came about. */
  evidence: Evidence | null;
}

/** $1: the only run that a terminal holds. Null: all those that no terminal holds. */
const MINE = `CASE WHEN $1::uuid IS NULL THEN r.held_until IS NULL
  ELSE r.id=$1 AND r.held_until IS NOT NULL END`;
const WAITING = `r.stopped_at IS NULL AND (t.status='queued' OR t.status='running' AND t.lease_until<=now())`;

export class TrialStore {
  /** `own`: the run of this terminal. */
  constructor(
    private readonly pool: pg.Pool,
    private readonly own: string | null = null,
  ) {}

  /** Shows that this terminal still holds its run. False once somebody took it over, or deleted it. */
  async keep(seconds = LEASE_SECONDS): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE runs SET held_until=now()+make_interval(secs => $2)
       WHERE id=$1 AND held_until IS NOT NULL`,
      [this.own, seconds],
    );
    return !!rowCount;
  }

  /** The next one in line, held for the caller while it keeps renewing it. */
  async claim(revision: string | null): Promise<Trial | null> {
    const { rows } = await this.pool.query<Trial>(
      `WITH next AS (
         SELECT t.id FROM trials t JOIN runs r ON r.id=t.run_id
         WHERE ${MINE} AND ${WAITING} AND t.due_at<=now()
         ORDER BY r.created_at,r.id,t.position LIMIT 1 FOR UPDATE OF t SKIP LOCKED
       ), held AS (
         UPDATE trials t SET status='running',claim=$2,attempts=attempts+1,started_at=now(),
           lease_until=now()+make_interval(secs => $3)
         FROM next WHERE t.id=next.id RETURNING t.*
       ), noted AS (
         UPDATE runs r SET revision=$4 FROM held WHERE r.id=held.run_id AND r.revision IS NULL
       )
       SELECT id,claim,run_id AS run,model,test,attempts FROM held`,
      [this.own, randomUUID(), LEASE_SECONDS, revision],
    );
    return rows[0] ?? null;
  }

  /** Milliseconds until the next one in line may start. Null: none waits. */
  async dueIn(): Promise<number | null> {
    const { rows } = await this.pool.query<{ ms: number | null }>(
      `SELECT ceil(extract(epoch FROM min(t.due_at)-now())*1000)::float8 AS ms
       FROM trials t JOIN runs r ON r.id=t.run_id WHERE ${MINE} AND ${WAITING}`,
      [this.own],
    );
    return rows[0]!.ms;
  }

  /** Whether any waits or runs, here or elsewhere. */
  async open(): Promise<boolean> {
    const { rows } = await this.pool.query<{ open: boolean }>(
      `SELECT EXISTS (SELECT FROM trials t JOIN runs r ON r.id=t.run_id
         WHERE ${MINE} AND (${WAITING} OR t.status='running' AND t.lease_until>now())) AS open`,
      [this.own],
    );
    return rows[0]!.open;
  }

  /** False once nobody wants it any more: someone stopped its run, or deleted it. */
  async renew({ id, claim }: Trial): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE trials t SET lease_until=now()+make_interval(secs => $3) FROM runs r
       WHERE t.id=$1 AND t.claim=$2 AND r.id=t.run_id
         AND r.stopped_because IS DISTINCT FROM 'person'`,
      [id, claim, LEASE_SECONDS],
    );
    return !!rowCount;
  }

  /** Saves what came of it. When that does not settle its test chat yet, another try joins the line. */
  finish(trial: Trial, done: Finished): Promise<boolean> {
    return this.holding(trial, async (db) => {
      const { result, checks, breach, errors, evidence, version, seconds, tokens } = done;
      await db.query(
        `UPDATE trials SET result=$2,checks=$3,breach=$4,errors=$5,evidence=$6,version=$7,seconds=$8,
           input_tokens=$9,cached_tokens=$10,output_tokens=$11 WHERE id=$1`,
        [
          trial.id,
          result,
          JSON.stringify(checks),
          breach,
          errors,
          evidence && JSON.stringify(evidence),
          version,
          seconds,
          tokens.input,
          tokens.cached,
          tokens.output,
        ],
      );
      await this.end(db, trial, "done", null);
      await this.again(db, trial);
    });
  }

  /** Ends one that something kept from saying anything. */
  fail(trial: Trial, reason: Obstacle, lost = 0): Promise<boolean> {
    return this.holding(trial, (db) => this.end(db, trial, "failed", reason, lost));
  }

  /**
   * Puts one back in line. With `pause` nothing of its run starts until someone lets it go on: the
   * next one would meet the same.
   */
  putBack(
    trial: Trial,
    {
      seconds = 0,
      counts = true,
      reason = null,
      pause,
      lost = 0,
    }: {
      seconds?: number;
      /** Whether it counts as an attempt. */
      counts?: boolean;
      reason?: Obstacle | null;
      pause?: "limit" | "key";
      lost?: number;
    } = {},
  ): Promise<boolean> {
    return this.holding(trial, async (db) => {
      await db.query(
        `UPDATE trials SET status='queued',claim=NULL,lease_until=NULL,started_at=NULL,reason=$2,
           attempts=attempts-$3,due_at=now()+make_interval(secs => $4),lost_tokens=lost_tokens+$5
         WHERE id=$1`,
        [trial.id, reason, counts ? 0 : 1, seconds, lost],
      );
      if (pause)
        await db.query(
          `UPDATE runs SET stopped_at=now(),stopped_because=$2 WHERE id=$1 AND stopped_at IS NULL`,
          [trial.run, pause],
        );
    });
  }

  private async again(db: Db, { run, model, test }: Trial) {
    // One at a time for each run, so that two that end together do not take the same place.
    const { rows } = await db.query<{ tries: number }>(
      "SELECT tries FROM runs WHERE id=$1 FOR UPDATE",
      [run],
    );
    const tries = await db.query<Try & { status: string }>(
      `SELECT status,result,breach FROM trials
       WHERE run_id=$1 AND model=$2 AND test=$3`,
      [run, model, test],
    );
    const over = tries.rows.filter(({ status }) => status === "done");
    if (over.length < tries.rows.length || standingOf(over, rows[0]!.tries) !== "open") return;
    await db.query(
      `INSERT INTO trials(run_id,position,model,test,repeat)
       SELECT $1,max(position)+1,$2,$3,$4 FROM trials WHERE run_id=$1`,
      [run, model, test, over.length + 1],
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

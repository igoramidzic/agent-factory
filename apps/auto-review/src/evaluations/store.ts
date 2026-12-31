/** The trials of the evaluations: which one is next, and what came out of each. */

import { randomUUID } from "node:crypto";
import { LEASE_SECONDS, type Effort, type ModelUsage } from "@af/core";
import { type Db, transaction } from "@af/db/connection";
import type { ReviewCase } from "@af/review-cases";
import type pg from "pg";
import { JUDGE, JUDGE_VERSION, type Grade, type Graded } from "./judge";
import type { TrialReview } from "./trial";
import { REVIEWER, REVIEWER_VERSION } from "../reviewer";

export interface TrialRun {
  id: string;
  claim: string;
  evaluation: string;
  /** What people call that evaluation. */
  name: string;
  kind: "reviews" | "judges";
  /** The model that the trial is about. */
  model: string;
  effort: Effort | null;
  /** The one that grades what it finds. Null when the trial is about grading. */
  judge: string | null;
  caseId: string;
  /** Tries so far, this one included. */
  attempts: number;
  /** The version of the case whose review an earlier try has kept. Only its grades are missing. */
  reviewed: string | null;
}

/** Why the model of a trial came to no result. It counts as if it had found nothing. */
export type Shortfall = "time" | "steps" | "size" | "refused" | "invalid";
/** What kept a trial from running. It says nothing about its model. */
export type Obstacle = "provider" | "unknown_model" | "judge" | "no_case" | "unknown";

/** A finding whose grade is known already, for a trial of a judge. */
export type KnownFinding = Graded & { known: { bug: string | null; because: string | null } };

/** What a model did, whatever came of it. */
export interface Work {
  seconds: number;
  usage: ModelUsage;
  /** The models that answered. */
  served: string[];
}

const EVERY_TOKEN = `t.input_tokens+t.output_tokens+t.judge_input_tokens+t.judge_output_tokens+t.lost_tokens`;
const WAITING = `e.stopped_at IS NULL AND (t.status='queued' OR t.status='running' AND t.lease_until<=now())`;

/** Trials that need no model whose name begins like this. All of them when it is null. */
const others = (parameter: string) =>
  `(${parameter}::text IS NULL OR NOT (starts_with(t.model,${parameter}) OR starts_with(coalesce(e.judge,''),${parameter})))`;

const testedAs = ({ version, group, lines, size, bugs }: ReviewCase) => ({
  version,
  group,
  lines,
  size,
  bugs: bugs.map(({ id, severity, kind, reach, title }) => ({ id, severity, kind, reach, title })),
});

export class TrialStore {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * The next trial in line, held for the caller while it keeps renewing it. `without`: none that
   * needs a model whose name begins like this.
   */
  async claim(without: string | null = null): Promise<TrialRun | null> {
    const { rows } = await this.pool.query<TrialRun>(
      `UPDATE trials r SET status='running',claim=$1,attempts=attempts+1,started_at=now(),
         lease_until=now()+make_interval(secs => $2)
       FROM evaluations x
       WHERE x.id=r.evaluation_id AND r.id=(
         SELECT t.id FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
         WHERE ${WAITING} AND t.due_at<=now() AND ${others("$3")}
         ORDER BY e.created_at,e.id,t.position LIMIT 1 FOR UPDATE OF t SKIP LOCKED)
       RETURNING r.id,r.claim,x.id AS evaluation,x.name,x.kind,r.model,r.effort,x.judge,
         r.case_id AS "caseId",r.attempts,CASE WHEN r.review IS NOT NULL THEN r.tested->>'version' END AS reviewed`,
      [randomUUID(), LEASE_SECONDS, without],
    );
    return rows[0] ?? null;
  }

  /** Milliseconds until the next trial in line may start. Null: none waits. */
  async dueIn(without: string | null = null): Promise<number | null> {
    const { rows } = await this.pool.query<{ ms: number | null }>(
      `SELECT ceil(extract(epoch FROM min(t.due_at)-now())*1000)::float8 AS ms
       FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
       WHERE ${WAITING} AND ${others("$1")}`,
      [without],
    );
    return rows[0]!.ms;
  }

  /** Whether any trial waits or runs, here or elsewhere. */
  async open(): Promise<boolean> {
    const { rows } = await this.pool.query<{ open: boolean }>(
      `SELECT EXISTS (SELECT FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
         WHERE ${WAITING} OR t.status='running' AND t.lease_until>now()) AS open`,
    );
    return rows[0]!.open;
  }

  /** Tells whoever shows the evaluations what this process does, and what its models are told. */
  async tell(settings: { model: string; effort: Effort; evaluations: number }) {
    await this.pool.query(
      `INSERT INTO instructions(version,kind,parts) SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS i(version text,kind text,parts jsonb) ON CONFLICT (version) DO NOTHING`,
      [
        JSON.stringify([
          { ...REVIEWER, kind: "reviewer" },
          { ...JUDGE, kind: "judge" },
        ]),
      ],
    );
    await this.pool.query(
      `INSERT INTO settings(model,effort,evaluations,reviewer_version,judge_version)
         VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (one) DO UPDATE SET model=$1,effort=$2,evaluations=$3,reviewer_version=$4,
         judge_version=$5,seen_at=now()`,
      [settings.model, settings.effort, settings.evaluations, REVIEWER_VERSION, JUDGE_VERSION],
    );
  }

  /** False once nobody wants the trial any more: someone stopped its evaluation, or deleted it. */
  async renew({ id, claim }: TrialRun): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE trials t SET lease_until=now()+make_interval(secs => $3) FROM evaluations e
       WHERE t.id=$1 AND t.claim=$2 AND e.id=t.evaluation_id
         AND e.stopped_because IS DISTINCT FROM 'person'`,
      [id, claim, LEASE_SECONDS],
    );
    return !!rowCount;
  }

  /** What is there to be graded, in its order. */
  async findings({ id }: TrialRun): Promise<Graded[]> {
    const { rows } = await this.pool.query<Graded>(
      "SELECT title,problem,path,line FROM trial_findings WHERE trial_id=$1 ORDER BY position",
      [id],
    );
    return rows;
  }

  /** Keeps a review, so that no other is needed when its judge fails. */
  async keep(
    run: TrialRun,
    test: ReviewCase,
    { usage: _, findings, ...review }: TrialReview,
    work: Work,
  ): Promise<boolean> {
    return this.holding(run, async (db) => {
      await this.add(db, run, findings);
      await this.worked(db, run, test, work, review);
    });
  }

  /** Ends a trial whose review has its grades. Nothing had to be graded when there is no work. */
  async grade(run: TrialRun, grades: Grade[], work?: Work): Promise<boolean> {
    return this.holding(run, async (db) => {
      await this.verdicts(db, run, grades);
      const { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0 } = work?.usage ?? {};
      await db.query(
        `UPDATE trials SET judge_version=$2,judge_input_tokens=$3,judge_cached_tokens=$4,
           judge_output_tokens=$5 WHERE id=$1`,
        [run.id, JUDGE_VERSION, inputTokens, cachedInputTokens, outputTokens],
      );
      await this.end(db, run, "done", null);
    });
  }

  /** Ends the trial of a judge, with what it said of each finding. */
  async judged(
    run: TrialRun,
    test: ReviewCase,
    findings: KnownFinding[],
    grades: Grade[],
    work: Work,
  ): Promise<boolean> {
    return this.holding(run, async (db) => {
      await this.add(db, run, findings);
      await this.verdicts(db, run, grades);
      await this.worked(db, run, test, work);
      await this.end(db, run, "done", null);
    });
  }

  /** Ends a trial whose model came to no result. A judge has then recognised none of the findings. */
  async fellShort(
    run: TrialRun,
    test: ReviewCase,
    known: KnownFinding[],
    reason: Shortfall,
    work: Work,
  ): Promise<boolean> {
    return this.holding(run, async (db) => {
      await this.add(db, run, known);
      await this.worked(db, run, test, work);
      await this.end(db, run, "done", reason);
    });
  }

  /** Ends a trial that something else than its model kept from a result. */
  async fail(run: TrialRun, reason: Obstacle, lost = 0): Promise<boolean> {
    return this.holding(run, (db) => this.end(db, run, "failed", reason, lost));
  }

  /**
   * Puts a trial back in line. With `pause` nothing of its evaluation runs until someone lets it go
   * on: the next trial would meet the same.
   */
  async putBack(
    run: TrialRun,
    {
      seconds = 0,
      counts = true,
      reason = null,
      pause,
      lost = 0,
    }: {
      seconds?: number;
      /** Whether the try counts as one. */
      counts?: boolean;
      reason?: Obstacle | null;
      pause?: "limit" | "key";
      lost?: number;
    } = {},
  ): Promise<boolean> {
    return this.holding(run, async (db) => {
      await db.query(
        `UPDATE trials SET status='queued',claim=NULL,lease_until=NULL,started_at=NULL,reason=$2,
           attempts=attempts-$3,due_at=now()+make_interval(secs => $4),lost_tokens=lost_tokens+$5
         WHERE id=$1`,
        [run.id, reason, counts ? 0 : 1, seconds, lost],
      );
      if (pause)
        await db.query(
          `UPDATE evaluations SET stopped_at=now(),stopped_because=$2
           WHERE id=$1 AND stopped_at IS NULL`,
          [run.evaluation, pause],
        );
    });
  }

  /** Runs the work only while the trial is still its holder's. */
  private holding(run: TrialRun, work: (db: Db) => Promise<unknown>): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        "SELECT 1 FROM trials WHERE id=$1 AND claim=$2 FOR UPDATE",
        [run.id, run.claim],
      );
      if (rowCount) await work(db);
      return !!rowCount;
    });
  }

  private async add(db: Db, { id }: TrialRun, findings: object[]) {
    await db.query("DELETE FROM trial_findings WHERE trial_id=$1", [id]);
    await db.query(
      `INSERT INTO trial_findings(trial_id,position,severity,title,problem,fix,path,line,known)
       SELECT $1,t.* FROM jsonb_to_recordset($2::jsonb) AS t(position integer,severity text,
         title text,problem text,fix text,path text,line integer,known jsonb)`,
      [id, JSON.stringify(findings.map((finding, position) => ({ ...finding, position })))],
    );
  }

  private async verdicts(db: Db, { id }: TrialRun, grades: Grade[]) {
    await db.query(
      `UPDATE trial_findings f SET verdict=t.verdict,bugs=t.bugs,because=t.because
       FROM jsonb_to_recordset($2::jsonb) AS t(position integer,verdict text,bugs text[],
         because text) WHERE f.trial_id=$1 AND f.position=t.position`,
      [id, JSON.stringify(grades.map((grade, position) => ({ ...grade, position })))],
    );
  }

  /** What the model of a trial did, with its review if there is one to keep. */
  private async worked(
    db: Db,
    run: TrialRun,
    test: ReviewCase,
    { seconds, usage, served }: Work,
    review?: Omit<TrialReview, "usage" | "findings">,
  ) {
    // What an earlier try has used is lost, since its review is replaced.
    await db.query(
      `UPDATE trials SET tested=$2,review=$3,${run.kind === "judges" ? "judge" : "reviewer"}_version=$4,
         seconds=$5,input_tokens=$6,cached_tokens=$7,output_tokens=$8,
         lost_tokens=lost_tokens+input_tokens+output_tokens WHERE id=$1`,
      [
        run.id,
        testedAs(test),
        { ...review, served },
        run.kind === "judges" ? JUDGE_VERSION : REVIEWER_VERSION,
        seconds,
        usage.inputTokens,
        usage.cachedInputTokens,
        usage.outputTokens,
      ],
    );
  }

  private async end(
    db: Db,
    run: TrialRun,
    status: "done" | "failed",
    reason: Shortfall | Obstacle | null,
    lost = 0,
  ) {
    await db.query(
      `UPDATE trials SET status=$2,reason=$3,claim=NULL,lease_until=NULL,finished_at=now(),
         lost_tokens=lost_tokens+$4 WHERE id=$1`,
      [run.id, status, reason, lost],
    );
    // What runs already may end. With nothing left to run there is nothing to stop.
    await db.query(
      `UPDATE evaluations e SET stopped_at=now(),stopped_because='tokens'
       WHERE e.id=$1 AND e.stopped_at IS NULL
         AND e.token_limit<=(SELECT sum(${EVERY_TOKEN}) FROM trials t WHERE t.evaluation_id=e.id)
         AND EXISTS (SELECT FROM trials t WHERE t.evaluation_id=e.id AND t.status='queued')`,
      [run.evaluation],
    );
  }
}

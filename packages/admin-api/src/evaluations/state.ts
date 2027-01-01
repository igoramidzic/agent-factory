/** Whether an evaluation goes on, and what people can do about that: stop it, let it go on, delete it. */

import type { Area, Database, Query } from "../database";
import { NotFound, Refused } from "../http";

/**
 * `running`: trials run or wait for a place. `stopped`: some are left that nobody runs. `finished`:
 * none is left.
 */
export type EvaluationState = "running" | "stopped" | "finished";

/**
 * Why no trial of it starts any more. `person`: somebody stopped it. `tokens`: it has used as many as
 * it may. `limit`: the account of a provider has used up what it may. `key`: a provider does not let
 * this account in. `closed`: whatever ran it has ended.
 */
export type StopReason = "person" | "tokens" | "limit" | "key" | "closed";

/**
 * Whether what was evaluated last is what is used now. `unknown`: nobody can say what is used now.
 * `changed`: no evaluation tried it. `running`: one does. `stopped`: one began to and was stopped.
 * `evaluated`: one has, and no report was saved. `reported`: there is a report on it.
 */
export type LatestState = "unknown" | "changed" | "running" | "stopped" | "evaluated" | "reported";

export const GONE = "There is no such evaluation. Somebody may have deleted it.";

/** Without anybody who runs trials, one that has some left does not go on, whatever its row says. */
export const asItIs = <T extends { state: EvaluationState; stopped: StopReason | null }>(
  evaluation: T,
  works: boolean,
): T =>
  works || evaluation.state !== "running"
    ? evaluation
    : { ...evaluation, state: "stopped", stopped: evaluation.stopped ?? "closed" };

/** Trials that are not over. One that runs may have lost its process. */
const OPEN = "t.status IN ('queued','running')";
/** Those that somebody can run now. */
const LEFT = "(t.status IN ('queued','failed') OR t.status='running' AND t.lease_until<=now())";

/**
 * What was left when the last one who ran trials went away waits until somebody lets it go on. It
 * would otherwise go first, and use tokens that nobody expects any more. `which`: a condition on `e`.
 */
export const leave = (db: Query, which = "true") =>
  db.query(
    `UPDATE evaluations e SET stopped_at=now(),stopped_because='closed' WHERE stopped_at IS NULL
       AND ${which} AND EXISTS (SELECT FROM trials t WHERE t.evaluation_id=e.id AND ${OPEN})`,
  );

/** Nobody else changes it until this is over. */
async function lock(db: Query, id: string): Promise<void> {
  const { rows } = await db.query("SELECT id FROM evaluations WHERE id=$1 FOR UPDATE", [id]);
  if (!rows.length) throw new NotFound(GONE);
}

/** Whether it has a trial that meets a condition on `t`. */
async function has(db: Query, id: string, condition: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT FROM trials t WHERE t.evaluation_id=$1 AND ${condition} LIMIT 1`,
    [id],
  );
  return rows.length > 0;
}

/** Starts no more of its trials. Those that run end within half a minute, and wait again. */
export const stopEvaluation = (database: Database, area: Area, id: string): Promise<void> =>
  database.change(area, async (db) => {
    await lock(db, id);
    if (!(await has(db, id, OPEN))) throw new Refused("It has finished in the meantime.");
    await db.query(
      `UPDATE evaluations SET stopped_because='person',stopped_at=coalesce(stopped_at,now())
       WHERE id=$1`,
      [id],
    );
  });

/** Runs what is left of it, and once more what failed. */
export async function goOn(db: Query, id: string): Promise<void> {
  await lock(db, id);
  if (!(await has(db, id, LEFT))) throw new Refused("Nothing of it is left to run.");
  await db.query("UPDATE evaluations SET stopped_because=NULL,stopped_at=NULL WHERE id=$1", [id]);
  await db.query(
    `UPDATE trials SET status='queued',attempts=0,reason=NULL,due_at=now(),finished_at=NULL
     WHERE evaluation_id=$1 AND status IN ('queued','failed')`,
    [id],
  );
}

export const deleteEvaluation = (database: Database, area: Area, id: string): Promise<void> =>
  database.change(area, async (db) => {
    await lock(db, id);
    await db.query("DELETE FROM evaluations WHERE id=$1", [id]);
  });

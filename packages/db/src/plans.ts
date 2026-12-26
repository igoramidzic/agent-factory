import { type Plan, planSchema } from "@af/core";
import type { Db } from "./db";

/** The plan that a turn of this chat ended with. `seq` is the event of its answer. */
export async function findPlan(db: Db, taskId: string, seq: number): Promise<Plan | undefined> {
  const { rows } = await db.query<{ plan: unknown }>(
    `SELECT payload->'plan' AS plan FROM task_events
     WHERE task_id=$1 AND seq=$2 AND type='task.completed'`,
    [taskId, seq],
  );
  return planSchema.safeParse(rows[0]?.plan).data;
}

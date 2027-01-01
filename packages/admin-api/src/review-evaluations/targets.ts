/** What new instructions have to reach before they can take the place of the old ones. */

import { z } from "zod";
import type { Database, Query } from "../database";
import { trialRows } from "./trials";

/** All but `failed` go by the instructions that they are compared with. */
export const TARGETS = z.strictObject({
  /** Of a hundred bugs, it may find so many fewer. */
  bugs: z.number().min(0).max(100),
  /** In ten reviews, it may raise so many more false alarms. */
  falseAlarms: z.number().min(0).max(100),
  /** Of a hundred reviews, so many may fail. */
  failed: z.number().min(0).max(100),
  /** It may use so many percent more tokens. Null: any number. */
  tokens: z.number().min(0).max(1000).nullable(),
});
export type Targets = z.output<typeof TARGETS>;
export const USUAL_TARGETS: Targets = { bugs: 0, falseAlarms: 0, failed: 2, tokens: 10 };

export type KeptTargets = Targets & {
  /** Nobody has changed them. */
  usual: boolean;
};

export async function targetsIn(db: Query): Promise<KeptTargets> {
  const [row] = await trialRows<{ value: unknown }>(db, "SELECT value FROM targets");
  // Those of another version of this app may lack one, or have one that is gone.
  const { success, data } = TARGETS.safeParse(row?.value);
  return success ? { ...data, usual: false } : { ...USUAL_TARGETS, usual: true };
}

/** Null goes back to the usual ones. */
export const setTargets = (
  database: Database,
  targets: Targets | null,
  by: string | null,
): Promise<void> =>
  database.change("reviews", async (db) => {
    await db.query(
      targets
        ? `INSERT INTO targets(value,set_by) VALUES($1,$2)
           ON CONFLICT (one) DO UPDATE SET value=$1,set_by=$2,set_at=now()`
        : "DELETE FROM targets",
      targets ? [JSON.stringify(targets), by] : [],
    );
  });

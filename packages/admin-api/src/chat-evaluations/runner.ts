/** Who holds the test chats: the evaluator beside the chats of a deployment, or a process of this machine. */

import type { Database, Query } from "../database";
import type { TrialWorker } from "../evaluations/worker";

/** The same, as a page shows it. */
export interface ChatRunner {
  /**
   * `ready`: whatever is started here runs. `new`: the evaluator of this deployment has never been
   * there. `gone`: it has said nothing for minutes. `broken`: the process on this machine ended with
   * an error.
   */
  state: "ready" | "new" | "gone" | "broken";
  /** Whether anybody holds test chats now, or would if there were one. */
  works: boolean;
  /** Test chats at once. */
  atOnce: number;
  /** When the evaluator of a deployment said something last. */
  seenAt: Date | null;
  /** What the process said last, if it is broken. */
  said: string[];
}

interface Service {
  atOnce: number;
  seenAt: Date;
  there: boolean;
}

/** The evaluator says each minute that it is there. */
async function serviceIn(db: Query): Promise<Service | null> {
  const { rows } = await db.query<{ made: boolean }>(
    "SELECT to_regclass('service') IS NOT NULL AS made",
  );
  if (!rows[0]!.made) return null;
  const service = await db.query<Service>(
    `SELECT at_once AS "atOnce",seen_at AS "seenAt",seen_at>now()-interval '3 minutes' AS there
     FROM service`,
  );
  return service.rows[0] ?? null;
}

export async function chatRunnerOf(database: Database, worker?: TrialWorker): Promise<ChatRunner> {
  if (worker) {
    const { running, atOnce, said } = worker.look();
    const state = said ? "broken" : "ready";
    return { state, works: running, atOnce, seenAt: null, said: said ?? [] };
  }
  const service = await database.read("evaluator", serviceIn);
  return {
    state: !service ? "new" : service.there ? "ready" : "gone",
    // It goes on by itself once it is back.
    works: !!service,
    atOnce: service?.atOnce ?? 0,
    seenAt: service?.seenAt ?? null,
    said: [],
  };
}

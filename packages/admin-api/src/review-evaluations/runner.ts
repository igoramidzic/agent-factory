/** Who runs the trials: auto review where it is deployed, or a process of this machine. */

import type { Effort } from "@af/core";
import type { Database, Query } from "../database";
import type { TrialWorker } from "../evaluations/worker";
import { trialRows, type Contender } from "./trials";

/** What auto review said about itself last. */
export interface ReviewerSettings extends Contender {
  effort: Effort;
  /** Trials that it runs at once. 0: none. */
  evaluations: number;
  seenAt: Date;
  /** It said so in the last minutes. */
  there: boolean;
}

export async function reviewerSettings(db: Query): Promise<ReviewerSettings | null> {
  const [settings] = await trialRows<ReviewerSettings>(
    db,
    `SELECT model,effort,evaluations,seen_at AS "seenAt",seen_at>now()-interval '3 minutes' AS there
     FROM settings`,
  );
  return settings ?? null;
}

export interface EvaluationWorker extends TrialWorker {
  /**
   * Has auto review write down which model it uses and what that is told. Where it runs, it does so by
   * itself. On one machine the code and the settings can have changed since.
   */
  tell(): Promise<void>;
}

export interface Runner {
  /**
   * `ready`: whatever is started here runs. `off`: the settings of auto review say that it runs
   * none. `new`: it has not made the tables for them yet. `gone`: it has said nothing for minutes.
   * `broken`: the process on this machine ended with an error.
   */
  state: "ready" | "off" | "new" | "gone" | "broken";
  /** Whether anybody runs trials now, or would if there were one. */
  works: boolean;
  /** Trials at once. */
  atOnce: number;
  /** When auto review said something last. */
  seenAt: Date | null;
  /** What the process said last, if it is broken. */
  said: string[];
}

export async function runnerOf(database: Database, worker?: EvaluationWorker): Promise<Runner> {
  const service = await database.read("reviews", reviewerSettings);
  const { evaluations = 0, there = false, seenAt = null } = service ?? {};
  if (!worker)
    return {
      state: !service ? "new" : !evaluations ? "off" : there ? "ready" : "gone",
      // It goes on by itself once it is back.
      works: evaluations > 0,
      atOnce: evaluations,
      seenAt,
      said: [],
    };
  const { running, atOnce, said } = worker.look();
  const helps = there && evaluations > 0;
  return {
    state: said ? "broken" : "ready",
    works: running || helps,
    atOnce: atOnce + (helps ? evaluations : 0),
    seenAt,
    said: said ?? [],
  };
}

/** Who runs the trials: auto review where it is deployed, or a process of this machine. */

import type { Database } from "../database";
import { reviewerSettings } from "./standing";

/** What the admin app has on one machine to work off what waits. */
export interface TrialWorker {
  look(): {
    running: boolean;
    /** Trials at once. */
    atOnce: number;
    /** What it said last, if it ended with an error. */
    said: string[] | null;
  };
  /** Makes the tables. Where auto review runs, it has done so. */
  prepare(): Promise<void>;
  /** Runs what waits, until nothing does. */
  wake(): void;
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

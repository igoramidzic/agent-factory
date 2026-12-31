/**
 * Whether what auto review uses now has been evaluated, and what changed since the last time. A model
 * reviews as well as it is told to, so new instructions are as good as new until somebody tried them.
 */

import { reviewCases } from "@af/review-cases";
import type { Database, Query } from "../database";
import { reportWith, type ReportRef } from "../reports";
import { evaluationIn } from "./evaluations";
import { changesOfInstructions, type EvaluationRef, type InstructionChange } from "./instructions";
import { reviewers } from "./report";
import type { Share } from "./results";
import { contenderKey, trialRows, type Contender } from "./trials";

/**
 * `unknown`: nobody can say what is used now. `changed`: no evaluation tried it. `running`: one does.
 * `stopped`: one began to and was stopped. `evaluated`: one has, and no report was saved. `reported`:
 * there is a report on it.
 */
export type LatestState = "unknown" | "changed" | "running" | "stopped" | "evaluated" | "reported";

export interface LatestReviews {
  state: LatestState;
  /** What reviews real requests now. */
  inUse: (Contender & { instructions: string }) | null;
  /** The evaluation that tried these instructions, or is about to. */
  evaluation: EvaluationRef | null;
  /** It tried them with the model that is in use. */
  sameModel: boolean;
  /** Pull requests that were reviewed with these instructions, of all that there are. */
  covered: Share;
  report: ReportRef | null;
  /** The last ones that were evaluated before. Null: there were none, or these were evaluated. */
  before: string | null;
  /** What is not the same since then. Null: nobody can say. */
  changes: InstructionChange[] | null;
}

async function coveredBy(db: Query, evaluations: string[]): Promise<Share> {
  const now = reviewCases().filter(({ size }) => size === null);
  const rows = await trialRows<{ id: string }>(
    db,
    `SELECT DISTINCT case_id AS id FROM trials
     WHERE evaluation_id=ANY($1::uuid[]) AND status='done' AND case_id=ANY($2)`,
    [evaluations, now.map(({ id }) => id)],
  );
  return { count: rows.length, of: now.length };
}

export const latestReviews = (
  database: Database,
  { works }: { works: boolean },
): Promise<LatestReviews> =>
  database.read("reviews", async (db): Promise<LatestReviews> => {
    const [settings] = await trialRows<Contender & { instructions: string | null }>(
      db,
      "SELECT model,effort,reviewer_version AS instructions FROM settings",
    );
    const answer = {
      inUse: null,
      evaluation: null,
      sameModel: false,
      covered: await coveredBy(db, []),
      report: null,
      before: null,
      changes: null,
    };
    const instructions = settings?.instructions;
    if (!instructions) return { ...answer, state: "unknown" };
    const inUse = { ...settings, instructions };

    const refs = await reviewers(db);
    /** One during which they changed says nothing about either. */
    const tells = ({ instructions: { reviewer } }: EvaluationRef) =>
      reviewer.length === 1 ? reviewer[0] : null;
    const isSame = (one: EvaluationRef) => contenderKey(one) === contenderKey(inUse);
    /** The newest one, and rather one with the model that is in use. */
    const best = (some: EvaluationRef[]) => some.find(isSame) ?? some[0];

    const mine = refs.filter((one) => tells(one) === instructions);
    const over = mine.filter(({ finished }) => finished);
    const evaluated = best(over);
    if (evaluated) {
      const report = await reportWith(
        db,
        over.map(({ id }) => id),
      );
      return {
        ...answer,
        state: report ? "reported" : "evaluated",
        inUse,
        evaluation: evaluated,
        sameModel: isSame(evaluated),
        covered: await coveredBy(
          db,
          over.map(({ id }) => id),
        ),
        report,
      };
    }

    const last = refs.find((one) => one.finished && tells(one));
    const before = last ? tells(last)! : null;
    const begun = best(mine);
    const state = begun && (await evaluationIn(db, { id: begun.id, works })).evaluation.state;
    return {
      ...answer,
      state: state === "running" ? "running" : begun ? "stopped" : "changed",
      inUse,
      evaluation: begun ?? null,
      sameModel: !!begun && isSame(begun),
      before,
      changes: before ? await changesOfInstructions(db, before, instructions) : null,
    };
  });

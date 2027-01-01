/** What people do to evaluations with the reviewer: start one, and let one go on that was stopped. */

import { EFFORTS } from "@af/core";
import { reviewCases, type ReviewCase } from "@af/review-cases";
import { z } from "zod";
import type { Database } from "../database";
import { goOn, leave } from "../evaluations/state";
import { Refused } from "../http";
import { EVALUATION_KINDS, USED } from "./evaluations";

const tokenLimit = z.int().min(1).max(1e12).nullable();
export const NEW_EVALUATION = z.strictObject({
  name: z.string().trim().max(120),
  kind: z.enum(EVALUATION_KINDS),
  model: z.string().min(1).max(200),
  /** Null for a judge, which always thinks as much. */
  effort: z.enum(EFFORTS).nullable(),
  /** Null when the model is tried as a judge itself. */
  judge: z.string().min(1).max(200).nullable(),
  cases: z.array(z.string().min(1).max(200)).min(1).max(500),
  repeats: z.int().min(1).max(5),
  tokenLimit,
});
export type NewEvaluation = z.output<typeof NEW_EVALUATION>;
export const CONTINUED = z.strictObject({ tokenLimit });

/** The most trials of one evaluation. */
export const MOST_TRIALS = 2000;

/**
 * Adds an evaluation with all its trials. The model gets each case once before it gets one again, and
 * the cases come in an order by chance. So what is there says something at any time.
 */
export async function createEvaluation(
  database: Database,
  { name, kind, model, effort, judge, cases, repeats, tokenLimit }: NewEvaluation,
  { by, available, works }: { by: string | null; available: string[]; works: boolean },
): Promise<{ id: string }> {
  const judging = kind === "judges";
  const known = new Map(reviewCases().map((test) => [test.id, test]));
  const tests = [...new Set(cases)].map((id) => known.get(id));
  if (tests.includes(undefined) || (judging && !tests.every(canJudge)))
    throw new Refused("One of these pull requests is not there any more. Open the form again.");
  for (const name of [model, ...(judging || !judge ? [] : [judge])])
    if (!available.includes(name)) throw new Refused(`${name} is not one of the models here.`);
  if (!judging && !judge) throw new Refused("Choose a model that grades.");
  const count = tests.length * repeats;
  if (count > MOST_TRIALS)
    throw new Refused(`These are ${count} trials. One evaluation can have ${MOST_TRIALS}.`);
  return database.change("reviews", async (db) => {
    if (!works) await leave(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO evaluations(name,kind,model,effort,judge,started_by,token_limit)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, kind, model, judging ? null : effort, judging ? null : judge, by, tokenLimit],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(evaluation_id,position,model,effort,case_id,repeat)
       SELECT e.id,row_number() OVER (ORDER BY r,md5(concat(e.id,r,c.id)))-1,e.model,e.effort,c.id,r
       FROM evaluations e,unnest($2::text[]) AS c(id),generate_series(1,$3::int) AS r WHERE e.id=$1`,
      [id, tests.map((test) => test!.id), repeats],
    );
    return { id };
  });
}

/** Whether findings on it have a grade that can be compared with what a judge says. */
const canJudge = (test: ReviewCase | undefined): boolean =>
  test?.size === null && test.labelled.length > 0;

/** Lets it go on, until it has used so many tokens. */
export const continueEvaluation = (
  database: Database,
  id: string,
  { tokenLimit, works }: z.output<typeof CONTINUED> & { works: boolean },
): Promise<void> =>
  database.change("reviews", async (db) => {
    if (!works) await leave(db);
    await goOn(db, id);
    const { rows } = await db.query<{ used: number }>(
      `SELECT ${USED} AS used FROM trials t WHERE t.evaluation_id=$1`,
      [id],
    );
    if (tokenLimit !== null && tokenLimit <= rows[0]!.used)
      throw new Refused("It has used more tokens than that already.");
    await db.query("UPDATE evaluations SET token_limit=$2 WHERE id=$1", [id, tokenLimit]);
  });

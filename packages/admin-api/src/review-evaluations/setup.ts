/** What there is to choose from for a new evaluation, with what each review took the last times. */

import { EFFORTS, type Effort } from "@af/core";
import { reviewCases, type CaseGroup } from "@af/review-cases";
import type { Tokens } from "../chats";
import type { Database } from "../database";
import { MOST_TRIALS } from "./changes";
import { reviewerSettings } from "./runner";
import { FINISHED, trialRows, type Contender } from "./trials";

/** What a review of a case took so far, to tell what an evaluation will take. */
export interface Usual extends Contender {
  caseId: string;
  tokens: Tokens;
  /** What it took to grade it. */
  judgeTokens: Tokens;
  seconds: number;
}

const average = (prefix: string) =>
  `jsonb_build_object('input',avg(t.${prefix}input_tokens)::int,
    'cached',avg(t.${prefix}cached_tokens)::int,'output',avg(t.${prefix}output_tokens)::int)`;

/** The models that the settings offer, and the one for authors. */
export interface Models {
  available: string[];
  author: string;
}

/** What an evaluation can try and grade with: these, and the model that reviews real requests. */
export const offered = ({ available, author }: Models, inUse: Contender | null) => [
  ...new Set([...available, ...(inUse ? [inUse.model] : []), author]),
];

export interface Setup {
  /** What can be chosen, in the order of the settings. */
  models: string[];
  efforts: readonly Effort[];
  /** Trials that one evaluation can have. */
  most: number;
  /** What reviews real requests, if auto review has said so. */
  inUse: Contender | null;
  /** The judge of the last evaluation, or else the model for authors. */
  judge: string;
  /** What the reviewer is told now. Null: auto review has not said so yet. */
  instructions: {
    version: string;
    /** Evaluations that tried it. */
    evaluations: number;
  } | null;
  cases: {
    id: string;
    group: CaseGroup;
    codebase: string;
    title: string;
    lines: number;
    bugs: number;
    size: number | null;
    /** Findings with a known grade. */
    labelled: number;
  }[];
  usual: Usual[];
}

export function setup(database: Database, given: Models): Promise<Setup> {
  return database.read("reviews", async (db) => {
    const settings = await reviewerSettings(db);
    const [last] = await trialRows<{ judge: string }>(
      db,
      "SELECT judge FROM evaluations WHERE judge IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    );
    const usual = await trialRows<Usual>(
      db,
      `SELECT t.model,t.effort,t.case_id AS "caseId",${average("")} AS tokens,
         ${average("judge_")} AS "judgeTokens",avg(t.seconds)::float8 AS seconds
       FROM trials t WHERE ${FINISHED} GROUP BY 1,2,3 ORDER BY 1,2,3`,
    );
    const [instructions] = await trialRows<NonNullable<Setup["instructions"]>>(
      db,
      `SELECT s.reviewer_version AS version,(SELECT count(DISTINCT t.evaluation_id)::int FROM trials t
         WHERE t.reviewer_version=s.reviewer_version) AS evaluations
       FROM settings s WHERE s.reviewer_version IS NOT NULL`,
    );
    const models = offered(given, settings);
    return {
      models,
      efforts: EFFORTS,
      most: MOST_TRIALS,
      inUse: settings && { model: settings.model, effort: settings.effort },
      judge: last && models.includes(last.judge) ? last.judge : given.author,
      instructions: instructions ?? null,
      cases: reviewCases().map(({ id, group, codebase, request, lines, bugs, size, labelled }) => ({
        id,
        group,
        codebase: codebase.name,
        title: request.title,
        size,
        lines: lines.added + lines.removed,
        bugs: bugs.length,
        labelled: labelled.length,
      })),
      usual,
    };
  });
}

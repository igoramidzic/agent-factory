/** The trials of evaluations, as auto review keeps them: one model on one test case, once. */

import type { Effort } from "@af/core";
import {
  reviewCases,
  type BugKind,
  type CaseGroup,
  type CaseSeverity,
  type Reach,
} from "@af/review-cases";
import type { Tokens } from "../chats";
import { AreaError, type Query } from "../database";
import { tokensOf } from "../evaluations/tokens";
import type { Outcome } from "./score";

/** `reviews`: models review, and a judge grades that. `judges`: models grade what has a grade. */
export type EvaluationKind = "reviews" | "judges";

/** One that takes part: a model, with how much it thinks. A judge always thinks as much. */
export interface Contender {
  model: string;
  effort: Effort | null;
}
export const contenderKey = ({ model, effort }: Contender) => `${model} ${effort ?? ""}`;

export type TrialStatus = "waiting" | "running" | "done" | "failed";
/** Why a model came to no result. That counts as if it had found nothing. */
export type Shortfall = "time" | "steps" | "size" | "refused" | "invalid";
/** What kept a trial from its result. It says nothing about the model, and does not count. */
export type Obstacle = "provider" | "unknown_model" | "judge" | "no_case" | "unknown";

/**
 * `found`: it reports planted bugs. `real`: it is right about something else. `false`: it is wrong.
 * `unclear`: the judge could not tell.
 */
export type Verdict = "found" | "real" | "false" | "unclear";
export type Ruling = Exclude<Verdict, "unclear">;

export interface TestedBug {
  id: string;
  severity: CaseSeverity;
  kind: BugKind;
  reach: Reach;
  title: string;
}

/** A test case as it was when it was tried. */
export interface TestedCase {
  version: string;
  /** Left out where there were no groups yet. All pull requests were everyday ones then. */
  group?: CaseGroup;
  lines: { added: number; removed: number };
  /** Set when it is one of several that only differ in their size. */
  size: number | null;
  bugs: TestedBug[];
}

export interface Trial extends Contender {
  id: string;
  evaluation: string;
  caseId: string;
  repeat: number;
  status: TrialStatus;
  reason: Shortfall | Obstacle | null;
  /** Null until its model has done its part. */
  tested: TestedCase | null;
  /** The version of what the reviewer was told, and of what the judge was. */
  reviewer: string | null;
  judge: string | null;
  /** The model that graded it. */
  judgeModel: string | null;
  finishedAt: Date | null;
  /** That its model took. */
  seconds: number | null;
  tokens: Tokens;
  judgeTokens: Tokens;
  /** The models that answered. A provider can let another one take over. */
  served: string[];
  /** How much of the change the model was given, from 0 to 1. */
  shown: number | null;
  /** The planted bugs that it found. */
  found: string[];
  verdicts: Record<Verdict, number>;
}

/** What a person said counts in place of what the judge did. */
export const VERDICT = "coalesce(f.ruling,f.verdict)";
export const BUGS = "CASE WHEN f.ruling IS NULL THEN f.bugs ELSE f.ruled_bugs END";
const count = (verdict: Verdict) => `'${verdict}',count(*) FILTER (WHERE ${VERDICT}='${verdict}')`;

/** One whose process went away is back in line. */
export const TRIAL_STATUS = `CASE WHEN t.status='queued' OR t.status='running' AND t.lease_until<=now()
  THEN 'waiting' ELSE t.status END`;

const TRIAL = `t.id,t.evaluation_id AS evaluation,t.model,t.effort,t.case_id AS "caseId",t.repeat,
  ${TRIAL_STATUS} AS status,t.reason,t.tested,t.reviewer_version AS reviewer,
  t.judge_version AS judge,e.judge AS "judgeModel",t.finished_at AS "finishedAt",t.seconds,
  ${tokensOf("")} AS tokens,${tokensOf("judge_")} AS "judgeTokens",
  coalesce(t.review->'served','[]') AS served,(t.review->>'shown')::float8 AS shown,
  ARRAY(SELECT DISTINCT bug FROM trial_findings f,unnest(${BUGS}) AS bug
    WHERE f.trial_id=t.id ORDER BY 1) AS found,
  (SELECT jsonb_build_object(${(["found", "real", "false", "unclear"] as const).map(count).join(",")})
    FROM trial_findings f WHERE f.trial_id=t.id) AS verdicts`;

/** Those that a model gets instructions for. */
export type InstructionsFor = "reviewer" | "judge";
const versions = (whom: InstructionsFor) =>
  `'${whom}',coalesce(jsonb_agg(DISTINCT t.${whom}_version)
    FILTER (WHERE t.${whom}_version IS NOT NULL),'[]')`;
/** The versions of what the models were told in several trials. */
export const TOLD = `jsonb_build_object(${versions("reviewer")},${versions("judge")})`;

/**
 * Whether the tables for this are there. Auto review makes them when it starts. `older`: they are from
 * when evaluations were called experiments or had several models, and what is in them only shows once
 * they are up to date.
 */
export async function trialTables(db: Query): Promise<"there" | "older" | "missing"> {
  const { rows } = await db.query<{ there: boolean; older: boolean; hidden: boolean }>(
    `SELECT EXISTS (SELECT FROM pg_attribute
         WHERE attrelid=to_regclass('evaluations') AND attname='model') AS there,
       coalesce(to_regclass('evaluations'),to_regclass('experiments')) IS NOT NULL AS older,
       EXISTS (SELECT FROM pg_namespace WHERE nspname=current_setting('search_path')
         AND NOT has_schema_privilege(oid,'USAGE')) AS hidden`,
  );
  const { there, older, hidden } = rows[0]!;
  // Without the right to look, they only seem to be missing. Asking for one says so.
  if (hidden) await db.query("SELECT FROM evaluations");
  return there ? "there" : older ? "older" : "missing";
}

/** For whoever only reads them. An empty page would look as if older evaluations were lost. */
export async function hasTrials(db: Query): Promise<boolean> {
  const tables = await trialTables(db);
  if (tables === "older")
    throw new AreaError("reviews", "outdated", "evaluations is of an older version");
  return tables === "there";
}

const UNDEFINED_TABLE = "42P01";

/** What a query finds in the tables of auto review for this. Without them there is nothing. */
export async function trialRows<T extends object>(
  db: Query,
  query: string,
  values: unknown[] = [],
): Promise<T[]> {
  if (!(await hasTrials(db))) return [];
  try {
    return (await db.query<T>(query, values)).rows;
  } catch (error) {
    // The first tables are there, so those of a later version are what is missing.
    if (error instanceof Error && (error as { code?: string }).code === UNDEFINED_TABLE)
      throw new AreaError("reviews", "outdated", error.message, error);
    throw error;
  }
}

/** The trials that meet a condition on `t` and `e`, in the order in which they run. */
export const trialsWhere = (db: Query, condition: string, values?: unknown[]): Promise<Trial[]> =>
  trialRows(
    db,
    `SELECT ${TRIAL} FROM trials t JOIN evaluations e ON e.id=t.evaluation_id WHERE ${condition}
     ORDER BY e.created_at,e.id,t.position`,
    values,
  );

/** For `trialsWhere`: a model came to a result, or showed that it cannot. */
export const FINISHED = "t.status='done' AND t.tested IS NOT NULL";

/** The one that ended last. */
export const newestOf = (trials: Trial[]) =>
  trials.reduce<Trial | undefined>(
    (last, trial) => (last && last.finishedAt! >= trial.finishedAt! ? last : trial),
    undefined,
  );

/** How many of them are where. */
export function statusesOf(trials: Trial[]): Record<TrialStatus, number> {
  const counts = { waiting: 0, running: 0, done: 0, failed: 0 };
  for (const { status } of trials) counts[status]++;
  return counts;
}

/** The case of a review that is over, as it was then. */
export const versionedCase = ({ caseId, tested }: Trial) => `${caseId} ${tested!.version}`;

/** Reviews that say something about a model: they are over, and no test of size. */
export const usual = (trials: Trial[]) =>
  trials.filter(({ status, tested }) => status === "done" && tested?.size === null);

/** Those that should have come to say something, whatever became of them. */
export function wanted(trials: Trial[]): Trial[] {
  const sizes = new Set(reviewCases().flatMap(({ id, size }) => (size === null ? [] : [id])));
  return trials.filter(({ caseId, tested }) =>
    tested ? tested.size === null : !sizes.has(caseId),
  );
}

export const groupOf = ({ tested }: Pick<Trial, "tested">): CaseGroup =>
  tested?.group ?? "standard";

/** What a trial that is over says about its model. */
export const outcomeOf = ({ caseId, tested, found, verdicts }: Trial): Outcome => ({
  caseId,
  planted: tested!.bugs.length,
  found: found.length,
  falseAlarms: verdicts.false,
});

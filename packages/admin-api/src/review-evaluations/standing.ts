/**
 * How the models stand over all evaluations, and how that changed.
 *
 * Scores can only be compared when the reviewer was told the same, the same model graded, and the
 * pull requests are the same. So the ranking has only trials that match the newest ones in that.
 */

import { reviewCases } from "@af/review-cases";
import type { Tokens } from "../chats";
import type { Database } from "../database";
import { grouped, type Score } from "../evaluations/statistics";
import { resultsOf, type ModelResult } from "./results";
import { reviewerSettings } from "./runner";
import {
  contenderKey,
  FINISHED,
  newestOf,
  trialRows,
  trialsWhere,
  versionedCase,
  type Contender,
  type Trial,
} from "./trials";

/** The pull requests, what the reviewer was told, or who judged and what that one was told. */
export type Difference = "cases" | "reviewer" | "judge";

/** A score that a model got in one evaluation. */
export interface PastScore extends Contender {
  evaluation: string;
  name: string;
  at: Date;
  score: Score;
  cases: number;
  /** Per review, on average. */
  tokens: Tokens;
  /** The model that graded. */
  judge: string | null;
  /** What was not the same for the score before it of the same model. Then the two cannot be compared. */
  differs: Difference[];
}

export interface Standing {
  /** The model that reviews real requests, if auto review has said so. */
  inUse: Contender | null;
  /** The judge of the trials below. */
  judge: string | null;
  results: ModelResult[];
  /** Pull requests that a full comparison has. */
  cases: number;
  /** Trials that the ranking leaves out, because something was different then. */
  older: number;
  /** All scores, the oldest first. */
  past: PastScore[];
}

/** Two evaluations with the same pull requests can differ in some, of which a trial failed. */
const NEARLY_ALL = 0.9;

function differences(before: Trial[], after: Trial[]): Difference[] {
  const [had, has] = [before, after].map((trials) => new Set(trials.map(versionedCase))) as [
    Set<string>,
    Set<string>,
  ];
  // Nobody graded where every review fell short.
  const judge = (trials: Trial[]) => trials.find(({ judge }) => judge)?.judge;
  const [told, tells] = [judge(before), judge(after)];
  const [one, other] = [newestOf(before)!, newestOf(after)!];
  const shared = [...had].filter((test) => has.has(test)).length;
  return [
    ...(shared < NEARLY_ALL * (had.size + has.size - shared) ? ["cases" as const] : []),
    ...(one.reviewer !== other.reviewer ? ["reviewer" as const] : []),
    ...(one.judgeModel !== other.judgeModel || (told && tells && told !== tells)
      ? ["judge" as const]
      : []),
  ];
}

export function standing(database: Database): Promise<Standing> {
  return database.read("reviews", async (db) => {
    const settings = await reviewerSettings(db);
    const cases = new Map(reviewCases().map((test) => [test.id, test]));
    const trials = await trialsWhere(db, `e.kind='reviews' AND ${FINISHED}`);
    const last = newestOf(trials);
    const graded = trials.filter(({ judge }) => judge);
    const current = newestOf(graded)?.judge;
    const gradedIn = grouped(graded, ({ evaluation }) => evaluation);
    // Nobody grades a review that fell short. It goes by those of its evaluation that have a grade.
    const judgedAlike = (trial: Trial) => {
      const by = trial.judge ? [trial] : gradedIn.get(trial.evaluation);
      return !by || by.some(({ judge }) => judge === current);
    };
    const alike = trials.filter(
      (trial) =>
        trial.reviewer === last?.reviewer &&
        trial.judgeModel === last?.judgeModel &&
        judgedAlike(trial) &&
        cases.get(trial.caseId)?.version === trial.tested!.version,
    );
    const evaluations = await trialRows<{ id: string; name: string; at: Date }>(
      db,
      "SELECT id,name,created_at AS at FROM evaluations WHERE kind='reviews'",
    );
    const names = new Map(evaluations.map((row) => [row.id, row]));
    const before = new Map<string, Trial[]>();
    const past = [
      ...grouped(
        trials.filter(({ tested }) => tested!.size === null),
        (trial) => `${trial.evaluation} ${contenderKey(trial)}`,
      ).values(),
    ].flatMap((group): PastScore[] => {
      const { evaluation, model, effort, judgeModel: judge } = group[0]!;
      const { name, at } = names.get(evaluation)!;
      const [{ score, cases, tokens }] = resultsOf(group) as [ModelResult];
      if (!score) return [];
      const key = contenderKey(group[0]!);
      const last = before.get(key);
      before.set(key, group);
      const differs = last ? differences(last, group) : [];
      return [{ evaluation, name, at, model, effort, score, cases, tokens, judge, differs }];
    });
    return {
      inUse: settings && { model: settings.model, effort: settings.effort },
      judge: last?.judgeModel ?? null,
      results: resultsOf(alike),
      cases: [...cases.values()].filter(({ size }) => size === null).length,
      older: trials.length - alike.length,
      past,
    };
  });
}

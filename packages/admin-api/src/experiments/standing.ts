/**
 * How the models stand over all experiments, how that changed, and how far the judge can be trusted.
 *
 * Scores can only be compared when the reviewer was told the same, the same model graded, and the
 * pull requests are the same. So the ranking has only trials that match the newest ones in that.
 */

import { EFFORTS, type Effort } from "@af/core";
import { reviewCases } from "@af/review-cases";
import type { Tokens } from "../chats";
import type { Database, Query } from "../database";
import { listOf, PAGE, type Listed } from "../http";
import { MOST_TRIALS } from "./experiments";
import { judgesOf, knownIn, type JudgeResult } from "./judges";
import { resultsOf, type ModelResult, type Share } from "./results";
import { grouped, type Score } from "./score";
import {
  contenderKey,
  hasTrials,
  trialsWhere,
  type Contender,
  type Ruling,
  type TestedBug,
  type Trial,
  type Verdict,
} from "./trials";

/** What auto review said about itself last. */
export interface ReviewerSettings extends Contender {
  effort: Effort;
  /** Trials that it runs at once. 0: none. */
  experiments: number;
  seenAt: Date;
  /** It said so in the last minutes. */
  there: boolean;
}

/** The pull requests, what the reviewer was told, or who judged and what that one was told. */
export type Difference = "cases" | "reviewer" | "judge";

/** A score that a model got in one experiment. */
export interface PastScore extends Contender {
  experiment: string;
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

const FINISHED = "t.status='done' AND t.tested IS NOT NULL";

export async function reviewerSettings(db: Query): Promise<ReviewerSettings | null> {
  if (!(await hasTrials(db))) return null;
  const { rows } = await db.query<ReviewerSettings>(
    `SELECT model,effort,experiments,seen_at AS "seenAt",seen_at>now()-interval '3 minutes' AS there
     FROM settings`,
  );
  return rows[0] ?? null;
}

/** Two experiments with the same pull requests can differ in some, of which a trial failed. */
const NEARLY_ALL = 0.9;

function differences(before: Trial[], after: Trial[]): Difference[] {
  const [had, has] = [before, after].map(
    (trials) => new Set(trials.map(({ caseId, tested }) => `${caseId} ${tested!.version}`)),
  ) as [Set<string>, Set<string>];
  // Nobody graded where every review fell short.
  const judge = (trials: Trial[]) => trials.find(({ judge }) => judge)?.judge;
  const [told, tells] = [judge(before), judge(after)];
  const [one, other] = [newest(before)!, newest(after)!];
  const shared = [...had].filter((test) => has.has(test)).length;
  return [
    ...(shared < NEARLY_ALL * (had.size + has.size - shared) ? ["cases" as const] : []),
    ...(one.reviewer !== other.reviewer ? ["reviewer" as const] : []),
    ...(one.judgeModel !== other.judgeModel || (told && tells && told !== tells)
      ? ["judge" as const]
      : []),
  ];
}

const newest = (trials: Trial[]) =>
  trials.reduce<Trial | undefined>(
    (last, trial) => (last && last.finishedAt! >= trial.finishedAt! ? last : trial),
    undefined,
  );

export function standing(database: Database): Promise<Standing> {
  return database.read("reviews", async (db) => {
    const settings = await reviewerSettings(db);
    const there = await hasTrials(db);
    const cases = new Map(reviewCases().map((test) => [test.id, test]));
    const trials = there ? await trialsWhere(db, `e.kind='reviews' AND ${FINISHED}`) : [];
    const last = newest(trials);
    const graded = trials.filter(({ judge }) => judge);
    const current = newest(graded)?.judge;
    const gradedIn = grouped(graded, ({ experiment }) => experiment);
    // Nobody grades a review that fell short. It goes by those of its experiment that have a grade.
    const judgedAlike = (trial: Trial) => {
      const by = trial.judge ? [trial] : gradedIn.get(trial.experiment);
      return !by || by.some(({ judge }) => judge === current);
    };
    const alike = trials.filter(
      (trial) =>
        trial.reviewer === last?.reviewer &&
        trial.judgeModel === last?.judgeModel &&
        judgedAlike(trial) &&
        cases.get(trial.caseId)?.version === trial.tested!.version,
    );
    const { rows } = there
      ? await db.query<{ id: string; name: string; at: Date }>(
          "SELECT id,name,created_at AS at FROM experiments WHERE kind='reviews'",
        )
      : { rows: [] };
    const names = new Map(rows.map((row) => [row.id, row]));
    const before = new Map<string, Trial[]>();
    const past = [
      ...grouped(
        trials.filter(({ tested }) => tested!.size === null),
        (trial) => `${trial.experiment} ${contenderKey(trial)}`,
      ).values(),
    ].flatMap((group): PastScore[] => {
      const { experiment, model, effort, judgeModel: judge } = group[0]!;
      const { name, at } = names.get(experiment)!;
      const [{ score, cases, tokens }] = resultsOf(group) as [ModelResult];
      if (!score) return [];
      const last = before.get(contenderKey(group[0]!));
      before.set(contenderKey(group[0]!), group);
      const differs = last ? differences(last, group) : [];
      return [{ experiment, name, at, model, effort, score, cases, tokens, judge, differs }];
    });
    return {
      inUse: settings && { model: settings.model, effort: settings.effort },
      judge: last?.judgeModel ?? null,
      results: resultsOf(alike, { several: true }),
      cases: [...cases.values()].filter(({ size }) => size === null).length,
      older: trials.length - alike.length,
      past,
    };
  });
}

/** A finding that a person said something about, or should. */
export interface GradedFinding {
  id: string;
  trial: string;
  model: string;
  caseId: string;
  title: string;
  problem: string;
  path: string;
  line: number;
  /** The bugs that are in its change. */
  planted: Pick<TestedBug, "id" | "title">[];
  verdict: Verdict;
  bugs: string[];
  because: string;
  ruling: Ruling | null;
  ruledBugs: string[];
  ruledBecause: string | null;
  ruledBy: string | null;
  ruledAt: Date | null;
}

export interface Grading {
  /** The judge of the newest experiment. */
  inUse: string | null;
  /** Findings with a known grade that a judge can be tried on. */
  labelled: Share;
  judges: JudgeResult[];
  /** Where the judge was sure and a person looked at it, how often both said the same. */
  people: Share;
  /** Findings that the judge was unsure about, or that surprised it, and nobody has looked at. */
  open: number;
}

/** What a person should look at. The judge says of `real` ones that the author of the case missed them. */
const TO_RULE = "f.known IS NULL AND f.ruling IS NULL AND f.verdict IN ('unclear','real')";
const SAME = `f.ruling=f.verdict AND (f.ruling<>'found'
  OR f.ruled_bugs @> f.bugs AND f.bugs @> f.ruled_bugs)`;

export function grading(database: Database): Promise<Grading> {
  return database.read("reviews", async (db) => {
    const labelled = reviewCases().flatMap((test) => (test.size === null ? test.labelled : []));
    const empty = {
      labelled: { count: labelled.filter(({ bug }) => bug).length, of: labelled.length },
    };
    if (!(await hasTrials(db)))
      return { ...empty, inUse: null, judges: [], people: { count: 0, of: 0 }, open: 0 };
    const trials = await trialsWhere(db, `e.kind='judges' AND ${FINISHED}`);
    const last = newest(trials);
    const versions = new Map(reviewCases().map(({ id, version }) => [id, version]));
    const alike = trials.filter(
      ({ judge, caseId, tested }) =>
        judge === last?.judge && versions.get(caseId) === tested!.version,
    );
    const { rows } = await db.query<{
      inUse: string | null;
      same: number;
      ruled: number;
      open: number;
    }>(
      `SELECT (SELECT judge FROM experiments WHERE kind='reviews' ORDER BY created_at DESC LIMIT 1)
           AS "inUse",
         (count(*) FILTER (WHERE f.ruling IS NOT NULL AND ${SAME}))::int AS same,
         (count(*) FILTER (WHERE f.ruling IS NOT NULL AND f.verdict<>'unclear'))::int AS ruled,
         (count(*) FILTER (WHERE ${TO_RULE}))::int AS open
       FROM trial_findings f`,
    );
    const { inUse, same, ruled, open } = rows[0]!;
    return {
      ...empty,
      inUse,
      open,
      people: { count: same, of: ruled },
      judges: judgesOf(alike, await knownIn(db, alike)),
    };
  });
}

export const GRADED_FILTERS = ["open", "ruled"] as const;

/** The findings that wait for a person, or those that one has ruled on, the newest first. */
export function gradedFindings(
  database: Database,
  { filter = "open", skip }: { filter?: (typeof GRADED_FILTERS)[number]; skip: number },
): Promise<Listed<GradedFinding>> {
  return database.read("reviews", async (db) => {
    if (!(await hasTrials(db))) return { total: 0, rows: [] };
    const { rows } = await db.query<GradedFinding & { total: number }>(
      `SELECT f.id,f.trial_id AS trial,t.model,t.case_id AS "caseId",f.title,f.problem,f.path,f.line,
         ARRAY(SELECT jsonb_build_object('id',bug->'id','title',bug->'title')
           FROM jsonb_array_elements(t.tested->'bugs') AS bug) AS planted,
         f.verdict,f.bugs,f.because,f.ruling,f.ruled_bugs AS "ruledBugs",
         f.ruled_because AS "ruledBecause",f.ruled_by AS "ruledBy",f.ruled_at AS "ruledAt",
         count(*) OVER ()::int AS total
       FROM trial_findings f JOIN trials t ON t.id=f.trial_id
       WHERE ${filter === "open" ? TO_RULE : "f.ruling IS NOT NULL"}
       ORDER BY ${filter === "open" ? "f.verdict='real'," : "f.ruled_at DESC,"}
         t.finished_at DESC,f.trial_id,f.position LIMIT ${PAGE} OFFSET $1`,
      [skip],
    );
    return listOf(rows);
  });
}

/** What a review of a case took so far, to tell what an experiment will take. */
export interface Usual extends Contender {
  caseId: string;
  /** Of the model and of the judge together. */
  tokens: number;
  seconds: number;
}

/** The models that the settings offer, and the one for authors. */
export interface Models {
  available: string[];
  author: string;
}

/** What an experiment can try and grade with: these, and the model that reviews real requests. */
export const offered = ({ available, author }: Models, inUse: Contender | null) => [
  ...new Set([...available, ...(inUse ? [inUse.model] : []), author]),
];

export interface Setup {
  /** What can be chosen, in the order of the settings. */
  models: string[];
  efforts: readonly Effort[];
  /** Trials that one experiment can have. */
  most: number;
  /** What reviews real requests, if auto review has said so. */
  inUse: Contender | null;
  /** The judge of the last experiment, or else the model for authors. */
  judge: string;
  cases: {
    id: string;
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
    const there = await hasTrials(db);
    const { rows: judges } = there
      ? await db.query<{ judge: string }>(
          "SELECT judge FROM experiments WHERE judge IS NOT NULL ORDER BY created_at DESC LIMIT 1",
        )
      : { rows: [] };
    const { rows: usual } = there
      ? await db.query<Usual>(
          `SELECT t.model,t.effort,t.case_id AS "caseId",avg(t.input_tokens+t.output_tokens
               +t.judge_input_tokens+t.judge_output_tokens)::int AS tokens,avg(t.seconds)::float8 AS seconds
           FROM trials t WHERE ${FINISHED} GROUP BY 1,2,3 ORDER BY 1,2,3`,
        )
      : { rows: [] };
    const models = offered(given, settings);
    const last = judges[0]?.judge;
    return {
      models,
      efforts: EFFORTS,
      most: MOST_TRIALS,
      inUse: settings && { model: settings.model, effort: settings.effort },
      judge: last && models.includes(last) ? last : given.author,
      cases: reviewCases().map(({ id, codebase, request, lines, bugs, size, labelled }) => ({
        id,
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

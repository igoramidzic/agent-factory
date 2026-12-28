/** Experiments with the reviewer: how each is doing and what came out, and how to start one. */

import { EFFORTS } from "@af/core";
import { reviewCases, type ReviewCase } from "@af/review-cases";
import { z } from "zod";
import type { Tokens } from "../chats";
import type { Database, Query } from "../database";
import { NotFound, Refused, type Listed } from "../http";
import { judgesOf, knownIn, misjudgedOf, type JudgeResult, type Misjudged } from "./judges";
import { resultsOf, type Handled, type ModelResult } from "./results";
import { grouped, sum } from "./score";
import {
  contenderKey,
  hasTrials,
  trialsWhere,
  TRIAL_STATUS,
  type Contender,
  type ExperimentKind,
  type Obstacle,
  type Shortfall,
  type Trial,
  type TrialStatus,
  type Verdict,
} from "./trials";

/**
 * `running`: trials run or wait for a place. `stopped`: some are left that nobody runs. `finished`:
 * none is left.
 */
export type ExperimentState = "running" | "stopped" | "finished";
/**
 * Why no trial of it starts any more. `person`: somebody stopped it. `tokens`: it has used as many as
 * it may. `limit`: the account of a provider has used up what it may. `key`: a provider does not let
 * this account in. `closed`: the admin app on the machine that ran it has ended.
 */
export type StopReason = "person" | "tokens" | "limit" | "key" | "closed";

export interface Experiment {
  id: string;
  name: string;
  kind: ExperimentKind;
  /** The model that grades. Null when models are tried as judges. */
  judge: string | null;
  startedBy: string | null;
  createdAt: Date;
  state: ExperimentState;
  stopped: StopReason | null;
  trials: Record<TrialStatus, number>;
  /** When the last trial ended. */
  lastAt: Date | null;
  /** Used so far by all that ran, the judge and what came to nothing included. */
  used: number;
  /** No trial starts once this many are used. */
  tokenLimit: number | null;
}

export interface ExperimentRow extends Experiment {
  /**
   * The best first, as far as that is known. The score of a judge is how many in a hundred of the
   * known grades it gave as well. `handles`: up to which size of a change it finds as much.
   */
  models: (Contender & { score: number | null; tied: boolean; handles: Handled | null })[];
  /** Pull requests in it, and how often each model gets each. */
  cases: number;
  repeats: number;
}

/** A test case in an experiment, as it was then. */
export interface ExperimentCase {
  id: string;
  title: string;
  /** The name of its codebase. */
  codebase: string;
  lines: number;
  bugs: number;
  size: number | null;
  /** It is not the same any more, or gone. */
  changed: boolean;
}

/** One trial in the table of all. */
export interface TrialCell extends Contender {
  id: string;
  caseId: string;
  repeat: number;
  status: TrialStatus;
  reason: Shortfall | Obstacle | null;
  planted: number;
  found: number;
  verdicts: Record<Verdict, number>;
}

export interface ExperimentDetail extends Experiment {
  results: ModelResult[];
  cases: ExperimentCase[];
  cells: TrialCell[];
  judges: JudgeResult[];
  misjudged: Misjudged[];
  /** What the judge used, which no model that was tried did. */
  judgeTokens: Tokens;
  /** What the reviewer was told changed while it ran, so that its trials are not all alike. */
  mixed: boolean;
}

const LIST = 20;

const EXPERIMENT = `e.id,e.name,e.kind,e.judge,e.started_by AS "startedBy",
  e.created_at AS "createdAt",e.token_limit::float8 AS "tokenLimit",c.*,
  CASE WHEN c.trials->>'waiting'='0' AND c.trials->>'running'='0' THEN 'finished'
    WHEN e.stopped_at IS NOT NULL AND c.trials->>'running'='0' THEN 'stopped'
    ELSE 'running' END AS state,e.stopped_because AS stopped`;
const EXPERIMENTS = `experiments e CROSS JOIN LATERAL (
  SELECT jsonb_build_object(${(["waiting", "running", "done", "failed"] as const)
    .map((status) => `'${status}',count(*) FILTER (WHERE ${TRIAL_STATUS}='${status}')`)
    .join(",")}) AS trials,max(t.finished_at) AS "lastAt",
    coalesce(sum(t.input_tokens+t.output_tokens+t.judge_input_tokens+t.judge_output_tokens
      +t.lost_tokens),0)::float8 AS used
  FROM trials t WHERE t.experiment_id=e.id) c`;

const casesById = () => new Map(reviewCases().map((test) => [test.id, test]));

/** Without anybody who runs trials, one that has some left does not go on, whatever its row says. */
const asItIs = <T extends Experiment>(experiment: T, works: boolean): T =>
  works || experiment.state !== "running"
    ? experiment
    : { ...experiment, state: "stopped", stopped: experiment.stopped ?? "closed" };

/** `works`: whether anybody runs trials now. */
export async function listExperiments(
  database: Database,
  { skip, works }: { skip: number; works: boolean },
): Promise<Listed<ExperimentRow>> {
  return database.read("reviews", async (db) => {
    if (!(await hasTrials(db))) return { total: 0, rows: [] };
    const { rows } = await db.query<Experiment & { total: number }>(
      `SELECT ${EXPERIMENT},(SELECT count(*)::int FROM experiments) AS total FROM ${EXPERIMENTS}
       ORDER BY e.created_at DESC,e.id LIMIT ${LIST} OFFSET $1`,
      [skip],
    );
    const all = await trialsWhere(db, "e.id=ANY($1::uuid[])", [rows.map(({ id }) => id)]);
    const trials = grouped(all, ({ experiment }) => experiment);
    const judges = new Set(rows.flatMap(({ id, kind }) => (kind === "judges" ? [id] : [])));
    const known = await knownIn(
      db,
      all.filter(({ experiment }) => judges.has(experiment)),
    );
    return {
      total: rows[0]?.total ?? 0,
      rows: rows.map(({ total: _, ...experiment }) => {
        const mine = trials.get(experiment.id) ?? [];
        return {
          ...asItIs(experiment, works),
          models:
            experiment.kind === "judges"
              ? judgesOf(mine, known).map(({ model, right, wrong }) => ({
                  model,
                  effort: null,
                  tied: false,
                  handles: null,
                  score:
                    right.of + wrong.of
                      ? (100 * (right.count + wrong.count)) / (right.of + wrong.of)
                      : null,
                }))
              : resultsOf(mine).map(({ model, effort, score, behind, handles }) => ({
                  model,
                  effort,
                  score: score?.value ?? null,
                  tied: !!behind?.tied,
                  handles,
                })),
          cases: new Set(mine.map(({ caseId }) => caseId)).size,
          repeats: Math.max(1, ...mine.map(({ repeat }) => repeat)),
        };
      }),
    };
  });
}

/** The cases of some trials. What a trial says of its case goes before how it is now. */
function casesOf(trials: Trial[]): ExperimentCase[] {
  const now = casesById();
  return [...grouped(trials, ({ caseId }) => caseId)]
    .map(([id, tries]) => {
      const tested = tries.find((trial) => trial.tested)?.tested;
      const test = now.get(id);
      const { added, removed } = tested?.lines ?? test?.lines ?? { added: 0, removed: 0 };
      return {
        id,
        title: test?.request.title ?? id,
        lines: added + removed,
        codebase: test?.codebase.name ?? id.split("/")[0]!,
        bugs: (tested ?? test)?.bugs.length ?? 0,
        size: tested?.size ?? test?.size ?? null,
        changed: !test || (!!tested && tested.version !== test.version),
      };
    })
    .sort((a, b) => (a.size ?? -1) - (b.size ?? -1) || (a.id < b.id ? -1 : 1));
}

export async function describeExperiment(
  database: Database,
  { id, works }: { id: string; works: boolean },
): Promise<ExperimentDetail> {
  return database.read("reviews", async (db) => {
    const { rows } = (await hasTrials(db))
      ? await db.query<Experiment>(`SELECT ${EXPERIMENT} FROM ${EXPERIMENTS} WHERE e.id=$1`, [id])
      : { rows: [] };
    const [experiment] = rows;
    if (!experiment)
      throw new NotFound("There is no such experiment. Somebody may have deleted it.");
    const trials = await trialsWhere(db, "e.id=$1", [id]);
    const judging = experiment.kind === "judges";
    const known = judging ? await knownIn(db, trials) : [];
    const total = (part: keyof Tokens) => sum(trials.map(({ judgeTokens }) => judgeTokens[part]));
    const versions = trials.flatMap(({ reviewer }) => (reviewer ? [reviewer] : []));
    return {
      ...asItIs(experiment, works),
      results: judging ? [] : resultsOf(trials),
      cases: casesOf(trials),
      cells: trials.map(
        ({ id, model, effort, caseId, repeat, status, reason, tested, found, verdicts }) => ({
          id,
          model,
          effort,
          caseId,
          repeat,
          status,
          reason,
          verdicts,
          planted: tested?.bugs.length ?? 0,
          found: found.length,
        }),
      ),
      judges: judging ? judgesOf(trials, known) : [],
      misjudged: misjudgedOf(known),
      judgeTokens: { input: total("input"), cached: total("cached"), output: total("output") },
      mixed: new Set(versions).size > 1,
    };
  });
}

const contender = z.strictObject({
  model: z.string().min(1).max(200),
  effort: z.enum(EFFORTS).nullable(),
});
const tokenLimit = z.int().min(1).max(1e12).nullable();
export const NEW_EXPERIMENT = z.strictObject({
  name: z.string().trim().max(120),
  kind: z.enum(["reviews", "judges"]),
  models: z.array(contender).min(1).max(12),
  /** Left out when models are tried as judges. */
  judge: z.string().min(1).max(200).nullable(),
  cases: z.array(z.string().min(1).max(200)).min(1).max(500),
  repeats: z.int().min(1).max(5),
  tokenLimit,
});
export type NewExperiment = z.output<typeof NEW_EXPERIMENT>;
export const CONTINUED = z.strictObject({ tokenLimit });

/** The most trials of one experiment. */
export const MOST_TRIALS = 2000;

/**
 * Adds an experiment with all its trials. Each model gets each case once before any gets one again,
 * and the cases come in an order by chance. So what is there says something at any time.
 */
export async function createExperiment(
  database: Database,
  { name, kind, models, judge, cases, repeats, tokenLimit }: NewExperiment,
  { by, available, works }: { by: string | null; available: string[]; works: boolean },
): Promise<{ id: string }> {
  const judging = kind === "judges";
  const known = casesById();
  const tests = [...new Set(cases)].map((id) => known.get(id));
  if (tests.includes(undefined) || (judging && !tests.every(canJudge)))
    throw new Refused("One of these pull requests is not there any more. Open the form again.");
  for (const { model } of [...models, ...(judging || !judge ? [] : [{ model: judge }])])
    if (!available.includes(model)) throw new Refused(`${model} is not one of the models here.`);
  if (!judging && !judge) throw new Refused("Choose a model that grades.");
  // A judge always thinks as much, so the same one twice would be the same.
  const contenders = [
    ...new Map(
      models
        .map(({ model, effort }) => ({ model, effort: judging ? null : effort }))
        .map((entry) => [contenderKey(entry), entry]),
    ).values(),
  ];
  const count = contenders.length * tests.length * repeats;
  if (count > MOST_TRIALS)
    throw new Refused(`These are ${count} trials. One experiment can have ${MOST_TRIALS}.`);
  return database.change("reviews", async (db) => {
    if (!works) await leave(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO experiments(name,kind,judge,started_by,token_limit) VALUES($1,$2,$3,$4,$5)
       RETURNING id`,
      [name, kind, judging ? null : judge, by, tokenLimit],
    );
    const { id } = rows[0]!;
    await db.query(
      `INSERT INTO trials(experiment_id,position,model,effort,case_id,repeat)
       SELECT $1::uuid,row_number() OVER (ORDER BY r,md5(concat($1::uuid,r,c.id)),m.n)-1,
         m.model,m.effort,c.id,r
       FROM jsonb_to_recordset($2::jsonb) AS m(model text,effort text,n integer),
         unnest($3::text[]) AS c(id),generate_series(1,$4::int) AS r`,
      [
        id,
        JSON.stringify(contenders.map((entry, n) => ({ ...entry, n }))),
        tests.map((test) => test!.id),
        repeats,
      ],
    );
    return { id };
  });
}

/** Whether findings on it have a grade that can be compared with what a judge says. */
export const canJudge = (test: ReviewCase | undefined): boolean =>
  test?.size === null && test.labelled.length > 0;

/**
 * What was left when the last one who ran trials went away waits until somebody lets it go on. It
 * would otherwise go first, and use tokens that nobody expects any more.
 */
const leave = (db: Query) =>
  db.query(
    `UPDATE experiments e SET stopped_at=now(),stopped_because='closed' WHERE stopped_at IS NULL
       AND EXISTS (SELECT FROM trials t WHERE t.experiment_id=e.id AND t.status IN ('queued','running'))`,
  );

/** Its state, for whoever is about to change it. */
async function held(db: Query, id: string) {
  await db.query("SELECT FROM experiments WHERE id=$1 FOR UPDATE", [id]);
  const { rows } = await db.query<Experiment>(
    `SELECT ${EXPERIMENT} FROM ${EXPERIMENTS} WHERE e.id=$1`,
    [id],
  );
  if (!rows[0]) throw new NotFound("There is no such experiment. Somebody may have deleted it.");
  return rows[0];
}

/** Starts no more of its trials. Those that run end within half a minute, and wait again. */
export const stopExperiment = (database: Database, id: string): Promise<void> =>
  database.change("reviews", async (db) => {
    const { state } = await held(db, id);
    if (state === "finished") throw new Refused("It has finished in the meantime.");
    await db.query(
      `UPDATE experiments SET stopped_because='person',stopped_at=coalesce(stopped_at,now())
       WHERE id=$1`,
      [id],
    );
  });

/** Runs what is left of it, and once more what failed. */
export const continueExperiment = (
  database: Database,
  id: string,
  { tokenLimit, works }: z.output<typeof CONTINUED> & { works: boolean },
): Promise<void> =>
  database.change("reviews", async (db) => {
    if (!works) await leave(db);
    const { trials, used } = await held(db, id);
    if (!trials.waiting && !trials.failed) throw new Refused("Nothing of it is left to run.");
    if (tokenLimit !== null && tokenLimit <= used)
      throw new Refused("It has used more tokens than that already.");
    await db.query(
      `UPDATE experiments SET stopped_because=NULL,stopped_at=NULL,token_limit=$2 WHERE id=$1`,
      [id, tokenLimit],
    );
    await db.query(
      `UPDATE trials SET status='queued',attempts=0,reason=NULL,due_at=now(),finished_at=NULL
       WHERE experiment_id=$1 AND status IN ('queued','failed')`,
      [id],
    );
  });

export const deleteExperiment = (database: Database, id: string): Promise<void> =>
  database.change("reviews", async (db) => {
    await held(db, id);
    await db.query("DELETE FROM experiments WHERE id=$1", [id]);
  });

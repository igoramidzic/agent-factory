/** Where people look over the judge's shoulder: what it left to them, and a sample of the rest. */

import { reviewCases } from "@af/review-cases";
import { z } from "zod";
import type { Database } from "../database";
import type { Share } from "../evaluations/statistics";
import { listOf, NotFound, PAGE, Refused, type Listed } from "../http";
import { judgesOf, knownIn, type JudgeResult } from "./judges";
import {
  FINISHED,
  hasTrials,
  newestOf,
  trialRows,
  trialsWhere,
  type Ruling,
  type TestedBug,
  type Verdict,
} from "./trials";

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
  /** The judge of the newest evaluation. */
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
/** Null where no person has said anything. */
export const AGREES = `f.ruling=f.verdict AND (f.ruling<>'found'
  OR f.ruled_bugs @> f.bugs AND f.bugs @> f.ruled_bugs)`;

/**
 * Those that a person should look at to tell how often the judge is right. Chance picks them, or they
 * would only say how it does with the hard ones. They stay the same while an evaluation does.
 */
const SAMPLE = 20;
export const SAMPLED = (evaluation: string) => `SELECT f.* FROM trial_findings f
  JOIN trials t ON t.id=f.trial_id WHERE t.evaluation_id=${evaluation} AND f.known IS NULL
    AND f.verdict<>'unclear' ORDER BY md5(f.id::text) LIMIT ${SAMPLE}`;

export function grading(database: Database): Promise<Grading> {
  return database.read("reviews", async (db) => {
    const labelled = reviewCases().flatMap((test) => (test.size === null ? test.labelled : []));
    const empty = {
      labelled: { count: labelled.filter(({ bug }) => bug).length, of: labelled.length },
    };
    if (!(await hasTrials(db)))
      return { ...empty, inUse: null, judges: [], people: { count: 0, of: 0 }, open: 0 };
    const trials = await trialsWhere(db, `e.kind='judges' AND ${FINISHED}`);
    const last = newestOf(trials);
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
      `SELECT (SELECT judge FROM evaluations WHERE kind='reviews' ORDER BY created_at DESC LIMIT 1)
           AS "inUse",
         (count(*) FILTER (WHERE ${AGREES}))::int AS same,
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

export const GRADED_FILTERS = ["open", "ruled", "sample"] as const;

/**
 * The findings that wait for a person, or those that one has ruled on, the newest first. `sample`:
 * those of one evaluation that chance picked, or of the newest one.
 */
export function gradedFindings(
  database: Database,
  {
    filter = "open",
    evaluation,
    skip,
  }: {
    filter?: (typeof GRADED_FILTERS)[number];
    evaluation?: string;
    skip: number;
  },
): Promise<Listed<GradedFinding>> {
  return database.read("reviews", async (db) => {
    if (!(await hasTrials(db))) return { total: 0, rows: [] };
    if (filter === "sample" && !evaluation) {
      const [newest] = await trialRows<{ id: string }>(
        db,
        `SELECT id FROM evaluations e WHERE kind='reviews' AND EXISTS (SELECT FROM trials t
           JOIN trial_findings f ON f.trial_id=t.id WHERE t.evaluation_id=e.id AND f.verdict IS NOT NULL)
         ORDER BY created_at DESC LIMIT 1`,
      );
      evaluation = newest?.id;
    }
    const sampled = filter === "sample";
    const { rows } = await db.query<GradedFinding & { total: number }>(
      `SELECT f.id,f.trial_id AS trial,t.model,t.case_id AS "caseId",f.title,f.problem,f.path,f.line,
         ARRAY(SELECT jsonb_build_object('id',bug->'id','title',bug->'title')
           FROM jsonb_array_elements(t.tested->'bugs') AS bug) AS planted,
         f.verdict,f.bugs,f.because,f.ruling,f.ruled_bugs AS "ruledBugs",
         f.ruled_because AS "ruledBecause",f.ruled_by AS "ruledBy",f.ruled_at AS "ruledAt",
         count(*) OVER ()::int AS total
       FROM ${sampled ? `(${SAMPLED("$2::uuid")})` : "trial_findings"} f JOIN trials t ON t.id=f.trial_id
       WHERE ${sampled ? "true" : filter === "open" ? TO_RULE : "f.ruling IS NOT NULL"}
       ORDER BY ${sampled ? "md5(f.id::text)," : filter === "open" ? "f.verdict='real'," : "f.ruled_at DESC,"}
         t.finished_at DESC,f.trial_id,f.position LIMIT ${PAGE} OFFSET $1`,
      [skip, ...(sampled ? [evaluation ?? null] : [])],
    );
    return listOf(rows);
  });
}

export const RULING = z.strictObject({
  /** Null takes back what a person said, so that the judge's grade counts again. */
  verdict: z.enum(["found", "real", "false"]).nullable(),
  bugs: z.array(z.string().max(200)).max(50),
  because: z.string().trim().max(2000),
});

/** What a person says of a finding counts in place of what the judge said. */
export const ruleOn = (
  database: Database,
  id: string,
  { verdict, bugs, because }: z.output<typeof RULING>,
  by: string | null,
): Promise<void> =>
  database.change("reviews", async (db) => {
    const { rows } = await db.query<{ planted: string[]; known: boolean }>(
      `SELECT f.known IS NOT NULL AS known,
         ARRAY(SELECT jsonb_array_elements(t.tested->'bugs')->>'id') AS planted
       FROM trial_findings f JOIN trials t ON t.id=f.trial_id WHERE f.id=$1 FOR UPDATE OF f`,
      [id],
    );
    const [finding] = rows;
    if (!finding) throw new NotFound("There is no such finding. Its evaluation may be deleted.");
    if (finding.known) throw new Refused("Its grade was known before the judge gave one.");
    const ruling: Ruling | null = verdict;
    const reported = ruling === "found" ? [...new Set(bugs)] : [];
    if (ruling === "found" && !reported.length) throw new Refused("Say which bug it reports.");
    if (reported.some((bug) => !finding.planted.includes(bug)))
      throw new Refused("This change has no such bug.");
    await db.query(
      `UPDATE trial_findings SET ruling=$2::text,ruled_bugs=$3,ruled_because=$4,ruled_by=$5,
         ruled_at=CASE WHEN $2::text IS NOT NULL THEN now() END WHERE id=$1`,
      [id, ruling, reported, ruling ? because || null : null, ruling ? by : null],
    );
  });

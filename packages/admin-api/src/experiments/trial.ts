/** One trial: what the model said, and what became of each finding. */

import { z } from "zod";
import { reviewCases, type CaseSeverity, type Place } from "@af/review-cases";
import type { Database } from "../database";
import { NotFound, Refused } from "../http";
import {
  BUGS,
  hasTrials,
  trialsWhere,
  VERDICT,
  type ExperimentKind,
  type Ruling,
  type TestedBug,
  type Trial,
  type Verdict,
} from "./trials";

export interface TrialFinding {
  id: string;
  severity: CaseSeverity | null;
  title: string;
  problem: string;
  fix: string | null;
  path: string;
  line: number;
  /** What counts: what a person said, or else the judge. Null: nobody graded it yet. */
  verdict: Verdict | null;
  /** The planted bugs that it reports. */
  bugs: string[];
  /** What the judge said. */
  judged: { verdict: Verdict; bugs: string[]; because: string } | null;
  ruling: { by: string | null; at: Date; because: string | null } | null;
  /** In a trial of a judge, the grade that was known. */
  known: { bug: string | null; because: string | null } | null;
}

/** A planted bug, with where it is while the case is still the same. */
export interface PlantedInTrial extends TestedBug {
  problem: string | null;
  /** What its author says of the change that is not so. */
  promise: string | null;
  places: Place[];
}

export interface TrialDetail extends Trial {
  kind: ExperimentKind;
  experimentName: string;
  title: string;
  /** The case is not the same any more, or gone. */
  changed: boolean;
  planted: PlantedInTrial[];
  overview: string | null;
  /** Findings that the reviewer dropped itself, after its second look. */
  refuted: number;
  omitted: { path: string; why: "kind" | "size" | "protected" }[];
  read: string[];
  findings: TrialFinding[];
  attempts: number;
  dueAt: Date;
}

export function describeTrial(database: Database, id: string): Promise<TrialDetail> {
  return database.read("reviews", async (db) => {
    const [trial] = (await hasTrials(db)) ? await trialsWhere(db, "t.id=$1", [id]) : [];
    if (!trial) throw new NotFound("There is no such trial. Its experiment may be deleted.");
    const { rows } = await db.query<
      Pick<TrialDetail, "kind" | "experimentName" | "overview" | "attempts" | "dueAt"> & {
        refuted: number | null;
        omitted: TrialDetail["omitted"] | null;
        read: string[] | null;
      }
    >(
      `SELECT e.kind,e.name AS "experimentName",t.attempts,t.due_at AS "dueAt",
         t.review->>'overview' AS overview,(t.review->>'refuted')::int AS refuted,
         t.review->'omitted' AS omitted,t.review->'read' AS read
       FROM trials t JOIN experiments e ON e.id=t.experiment_id WHERE t.id=$1`,
      [id],
    );
    const { refuted, omitted, read, ...more } = rows[0]!;
    const { rows: findings } = await db.query<TrialFinding>(
      `SELECT f.id,f.severity,f.title,f.problem,f.fix,f.path,f.line,${VERDICT} AS verdict,
         ${BUGS} AS bugs,f.known,
         CASE WHEN f.verdict IS NOT NULL THEN jsonb_build_object('verdict',f.verdict,
           'bugs',f.bugs,'because',f.because) END AS judged,
         CASE WHEN f.ruling IS NOT NULL THEN jsonb_build_object('by',f.ruled_by,'at',f.ruled_at,
           'because',f.ruled_because) END AS ruling
       FROM trial_findings f WHERE f.trial_id=$1 ORDER BY f.position`,
      [id],
    );
    const test = reviewCases().find((one) => one.id === trial.caseId);
    const same = !!test && (!trial.tested || trial.tested.version === test.version);
    const now = new Map(same ? test.bugs.map((bug) => [bug.id, bug]) : []);
    return {
      ...trial,
      ...more,
      title: test?.request.title ?? trial.caseId,
      changed: !same,
      planted:
        (trial.tested ?? test)?.bugs.map(({ id, severity, kind, reach, title }) => ({
          id,
          severity,
          kind,
          reach,
          title,
          problem: now.get(id)?.problem ?? null,
          promise: now.get(id)?.promise ?? null,
          places: now.get(id)?.places ?? [],
        })) ?? [],
      refuted: refuted ?? 0,
      omitted: omitted ?? [],
      read: read ?? [],
      findings,
    };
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
    if (!finding) throw new NotFound("There is no such finding. Its experiment may be deleted.");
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

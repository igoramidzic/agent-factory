/** One trial: what the model said, and what became of each finding. */

import { reviewCases, type CaseSeverity, type Place } from "@af/review-cases";
import type { Database } from "../database";
import { NotFound } from "../http";
import {
  BUGS,
  trialsWhere,
  VERDICT,
  type EvaluationKind,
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
  kind: EvaluationKind;
  evaluationName: string;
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
    const [trial] = await trialsWhere(db, "t.id=$1", [id]);
    if (!trial) throw new NotFound("There is no such trial. Its evaluation may be deleted.");
    const { rows } = await db.query<
      Pick<TrialDetail, "kind" | "evaluationName" | "overview" | "attempts" | "dueAt"> & {
        refuted: number | null;
        omitted: TrialDetail["omitted"] | null;
        read: string[] | null;
      }
    >(
      `SELECT e.kind,e.name AS "evaluationName",t.attempts,t.due_at AS "dueAt",
         t.review->>'overview' AS overview,(t.review->>'refuted')::int AS refuted,
         t.review->'omitted' AS omitted,t.review->'read' AS read
       FROM trials t JOIN evaluations e ON e.id=t.evaluation_id WHERE t.id=$1`,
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

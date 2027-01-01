/** How far a model can be trusted to grade: what it said of findings whose grade was known. */

import type { Tokens } from "../chats";
import type { Query } from "../database";
import { grouped, sum, type Share } from "../evaluations/statistics";
import { allTokens } from "../evaluations/tokens";
import {
  contenderKey,
  statusesOf,
  VERDICT,
  type Trial,
  type TrialStatus,
  type Verdict,
} from "./trials";

/** A finding on which a judge was wrong or could not tell. */
export interface Misjudged {
  id: string;
  trial: string;
  model: string;
  caseId: string;
  title: string;
  problem: string;
  path: string;
  line: number;
  /** The bug that it reports. Null: it is wrong, for this reason. */
  bug: string | null;
  /** What that bug is. Null also when the pull request does not say so. */
  bugTitle: string | null;
  because: string | null;
  verdict: Verdict;
  bugs: string[];
  /** What the judge said. */
  said: string;
}

/** Its trials are counted by what became of them. */
export interface JudgeResult extends Record<TrialStatus, number> {
  model: string;
  /** Of those done, the ones without a result. It recognised none of their findings. */
  unfinished: number;
  /** Findings that report a bug, and those of them that it took for that bug. */
  right: Share;
  /** Findings that are wrong, and those of them that it saw through. */
  wrong: Share;
  /** Those of both that it left to a person. */
  unclear: number;
  /** For all of its trials. */
  tokens: Tokens;
  seconds: number;
}

/** One finding that a judge was given in a trial, with the grade that was known. */
export interface Known extends Omit<Misjudged, "verdict" | "said" | "bugTitle"> {
  /** Both null: it came to no result. */
  verdict: Verdict | null;
  said: string | null;
  agrees: boolean;
}

/** Those that it graded, and otherwise than is known. */
export function misjudgedOf(known: Known[], trials: Trial[]): Misjudged[] {
  const bugs = new Map(trials.map(({ id, tested }) => [id, tested?.bugs ?? []]));
  return known.flatMap(({ agrees, verdict, said, ...finding }) => {
    if (agrees || !verdict) return [];
    const bug = bugs.get(finding.trial)?.find(({ id }) => id === finding.bug);
    return [{ ...finding, bugTitle: bug?.title ?? null, verdict, said: said ?? "" }];
  });
}

/** How many of the grades that were known it gave as well, by trial. */
export const agreedIn = (known: Known[]): Map<string, Share> =>
  new Map(
    [...grouped(known, ({ trial }) => trial)].map(([trial, findings]) => [
      trial,
      { count: findings.filter(({ agrees }) => agrees).length, of: findings.length },
    ]),
  );

export async function knownIn(db: Query, trials: Trial[]): Promise<Known[]> {
  const { rows } = await db.query<Known>(
    `SELECT f.id,f.trial_id AS trial,t.model,t.case_id AS "caseId",f.title,f.problem,f.path,f.line,
       f.known->>'bug' AS bug,f.known->>'because' AS because,${VERDICT} AS verdict,f.bugs,
       f.because AS said,CASE WHEN f.known->>'bug' IS NULL THEN coalesce(f.verdict='false',false)
         ELSE f.known->>'bug'=ANY(f.bugs) END AS agrees
     FROM trial_findings f JOIN trials t ON t.id=f.trial_id
     WHERE f.trial_id=ANY($1::uuid[]) AND f.known IS NOT NULL
     ORDER BY t.case_id,f.title,t.model,f.id`,
    [trials.filter(({ status }) => status === "done").map(({ id }) => id)],
  );
  return rows;
}

/** How the judge did that one evaluation is about. Null: it has no trial. */
export const judgedIn = (trials: Trial[], known: Known[]): JudgeResult | null =>
  judgesOf(trials, known)[0] ?? null;

/** The judges, the most reliable first. */
export function judgesOf(trials: Trial[], known: Known[]): JudgeResult[] {
  const share = (rows: Known[]): Share => ({
    count: rows.filter(({ agrees }) => agrees).length,
    of: rows.length,
  });
  const rate = ({ count, of }: Share) => (of ? count / of : 0);
  return [...grouped(trials, contenderKey).values()]
    .map((group): JudgeResult => {
      const { model } = group[0]!;
      const mine = new Set(group.map(({ id }) => id));
      const graded = known.filter(({ trial }) => mine.has(trial));
      return {
        model,
        ...statusesOf(group),
        unfinished: group.filter(({ status, reason }) => status === "done" && reason).length,
        right: share(graded.filter(({ bug }) => bug)),
        wrong: share(graded.filter(({ bug }) => !bug)),
        unclear: graded.filter(({ verdict }) => verdict === "unclear").length,
        tokens: allTokens(group.map(({ tokens }) => tokens)),
        seconds: sum(group.map(({ seconds }) => seconds ?? 0)),
      };
    })
    .sort((a, b) => rate(b.right) + rate(b.wrong) - rate(a.right) - rate(a.wrong));
}

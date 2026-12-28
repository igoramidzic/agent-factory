/** How far a model can be trusted to grade: what it said of findings whose grade was known. */

import type { Tokens } from "../chats";
import type { Database } from "../database";
import { grouped } from "./score";
import type { Share } from "./results";
import { contenderKey, VERDICT, type Trial, type Verdict } from "./trials";

type Query = Parameters<Parameters<Database["read"]>[1]>[0];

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
  because: string | null;
  verdict: Verdict;
  bugs: string[];
  /** What the judge said. */
  said: string;
}

export interface JudgeResult {
  model: string;
  /** Trials by what became of them. */
  waiting: number;
  running: number;
  done: number;
  failed: number;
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
export interface Known extends Omit<Misjudged, "verdict" | "said"> {
  /** Both null: it came to no result. */
  verdict: Verdict | null;
  said: string | null;
  agrees: boolean;
}

/** Those that it graded, and otherwise than is known. */
export const misjudgedOf = (known: Known[]): Misjudged[] =>
  known.flatMap(({ agrees, verdict, said, ...finding }) =>
    agrees || !verdict ? [] : [{ ...finding, verdict, said: said ?? "" }],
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
      const status = (wanted: Trial["status"]) =>
        group.filter(({ status }) => status === wanted).length;
      const total = (part: keyof Tokens) =>
        group.reduce((sum, { tokens }) => sum + tokens[part], 0);
      return {
        model,
        ...{ waiting: status("waiting"), running: status("running") },
        ...{ done: status("done"), failed: status("failed") },
        unfinished: group.filter(({ status, reason }) => status === "done" && reason).length,
        right: share(graded.filter(({ bug }) => bug)),
        wrong: share(graded.filter(({ bug }) => !bug)),
        unclear: graded.filter(({ verdict }) => verdict === "unclear").length,
        tokens: { input: total("input"), cached: total("cached"), output: total("output") },
        seconds: group.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0),
      };
    })
    .sort((a, b) => rate(b.right) + rate(b.wrong) - rate(a.right) - rate(a.wrong));
}

/** The pull requests that models are tried on, and how hard each of them is. */

import { reviewDiff, type ReviewDiff } from "@af/core";
import {
  reviewCases,
  type Codebase,
  type KnownClaim,
  type PlantedBug,
  type ReviewCase,
} from "@af/review-cases";
import type { Database } from "../database";
import { NotFound } from "../http";
import type { Share } from "./results";
import { grouped, sum } from "./score";
import {
  contenderKey,
  hasTrials,
  trialsWhere,
  VERDICT,
  type Contender,
  type TestedBug,
  type Trial,
  type Verdict,
} from "./trials";

export interface TestCase {
  id: string;
  codebase: Codebase;
  title: string;
  lines: { added: number; removed: number };
  files: number;
  /** Set when it is one of several that only differ in their size. */
  size: number | null;
  bugs: (TestedBug & { found: Share })[];
  /** Reviews of it as it is now. */
  reviews: number;
  /** Wrong findings in all of them. */
  falseAlarms: number;
}

/** A finding about something that nobody planted. */
export interface OtherFinding {
  id: string;
  trial: string;
  model: string;
  title: string;
  path: string;
  line: number;
  verdict: Exclude<Verdict, "found">;
  because: string | null;
}

type DiffFile = ReviewDiff["files"][number];
export interface ChangedFileOfTest extends Pick<DiffFile, "status"> {
  path: string;
  added: number;
  removed: number;
  /** Null: it is one of the services that only make the change bigger. */
  lines: DiffFile["lines"] | null;
}

export interface TestCaseDetail extends TestCase {
  request: ReviewCase["request"];
  changed: ChangedFileOfTest[];
  planted: PlantedBug[];
  known: KnownClaim[];
  /** By model, how often it found each bug, in their order. */
  models: (Contender & { reviews: number; found: Share[]; falseAlarms: number })[];
  others: OtherFinding[];
}

const OTHERS = 50;

/** Trials of a case that is still the same, and that came to an end. */
const counting = (trials: Trial[], test: ReviewCase) =>
  trials.filter(
    ({ caseId, status, tested }) =>
      caseId === test.id && status === "done" && tested?.version === test.version,
  );

const foundIn = (trials: Trial[], bug: string): Share => ({
  count: trials.filter(({ found }) => found.includes(bug)).length,
  of: trials.length,
});

function caseWith(test: ReviewCase, trials: Trial[]): TestCase {
  return {
    id: test.id,
    codebase: test.codebase,
    title: test.request.title,
    lines: test.lines,
    files: test.changes.length,
    size: test.size,
    bugs: test.bugs.map(({ id, severity, kind, reach, title }) => ({
      id,
      severity,
      kind,
      reach,
      title,
      found: foundIn(trials, id),
    })),
    reviews: trials.length,
    falseAlarms: sum(trials.map(({ verdicts }) => verdicts.false)),
  };
}

/** The change, without the text of what is only there to make it bigger. */
function changedIn({ changes, bugs, size }: ReviewCase): ChangedFileOfTest[] {
  const service = size === null ? "" : bugs[0]!.places[0]!.path.split("/").slice(0, 2).join("/");
  return reviewDiff(changes, { agent: true }).files.map(({ newPath, status, lines }) => ({
    path: newPath,
    status,
    // The line above a hunk has no number on either side.
    added: lines.filter((line) => line.new && !line.old).length,
    removed: lines.filter((line) => line.old && !line.new).length,
    lines: newPath.startsWith(service) ? lines : null,
  }));
}

export function listCases(database: Database): Promise<TestCase[]> {
  return database.read("reviews", async (db) => {
    const trials = (await hasTrials(db))
      ? await trialsWhere(db, "e.kind='reviews' AND t.status='done'")
      : [];
    return reviewCases().map((test) => caseWith(test, counting(trials, test)));
  });
}

export function describeCase(database: Database, id: string): Promise<TestCaseDetail> {
  const test = reviewCases().find((one) => one.id === id);
  if (!test) throw new NotFound("There is no such pull request among the tests.");
  return database.read("reviews", async (db) => {
    const there = await hasTrials(db);
    const trials = counting(
      there
        ? await trialsWhere(db, "e.kind='reviews' AND t.status='done' AND t.case_id=$1", [id])
        : [],
      test,
    );
    const { rows: others } = there
      ? await db.query<OtherFinding>(
          `SELECT f.id,f.trial_id AS trial,t.model,f.title,f.path,f.line,${VERDICT} AS verdict,
             coalesce(f.ruled_because,f.because) AS because
           FROM trial_findings f JOIN trials t ON t.id=f.trial_id
           WHERE f.trial_id=ANY($1::uuid[]) AND ${VERDICT}<>'found'
           ORDER BY array_position(ARRAY['unclear','real','false'],${VERDICT}),f.path,f.line,
             t.finished_at DESC,f.id LIMIT ${OTHERS}`,
          [trials.map((trial) => trial.id)],
        )
      : { rows: [] };
    return {
      ...caseWith(test, trials),
      request: test.request,
      changed: changedIn(test),
      planted: test.bugs,
      known: test.known,
      models: [...grouped(trials, contenderKey).values()]
        .map((mine) => ({
          model: mine[0]!.model,
          effort: mine[0]!.effort,
          reviews: mine.length,
          found: test.bugs.map((bug) => foundIn(mine, bug.id)),
          falseAlarms: sum(mine.map(({ verdicts }) => verdicts.false)),
        }))
        .sort(
          (a, b) =>
            sum(b.found.map(({ count, of }) => count / of)) -
            sum(a.found.map(({ count, of }) => count / of)),
        ),
      others,
    };
  });
}

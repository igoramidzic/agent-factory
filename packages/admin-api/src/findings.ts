/** What auto review wrote, and how the people who got it took it. */

import type { Database, Query } from "./database";
import { listOf, PAGE, patterns, type Listed } from "./http";
import type { ReviewedRequest } from "./reviews";

export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * What became of a finding. `fixed`: the problem is gone, whoever settled its thread. `rejected`: people
 * said that it is none or not worth it, or a later review took it back. `agreed`: they said that it is
 * right, and merged without a fix. `resolved`: somebody resolved it and said nothing. `ignored`: the
 * request was merged and nobody had reacted in any way. `closed`: the request was not merged. `open`: it
 * is not decided yet.
 */
export const FINDING_OUTCOMES = [
  "fixed",
  "agreed",
  "resolved",
  "ignored",
  "rejected",
  "closed",
  "open",
] as const;
export type FindingOutcome = (typeof FINDING_OUTCOMES)[number];
/** Those that a request can end with once it is merged and looked at. */
export type Ending = Exclude<FindingOutcome, "closed" | "open">;

/** Why one was turned down. `retracted`: by a later review. `thumbs`: there are only reactions. */
export type Objection = "wrong" | "intended" | "minor" | "retracted" | "thumbs";

export interface Finding {
  id: string;
  severity: Severity;
  outcome: FindingOutcome;
  /** Null: it was not turned down. */
  objection: Objection | null;
  title: string;
  problem: string;
  fix: string;
  path: string;
  line: number;
  /** Its comment. Null: it was not posted. */
  url: string | null;
  good: number;
  bad: number;
  /** How many of each emoji it got, by its name on the code host. */
  reactions: Record<string, number>;
  /** How many answers people wrote below it. */
  replies: number;
  /** What people said or what the code does now, in the words of a model. */
  because: string | null;
  createdAt: Date;
}

export interface FindingRow extends Finding {
  review: ReviewedRequest;
}

export const FINDING_SORTS = ["newest", "bad", "good"] as const;
export type FindingSort = (typeof FINDING_SORTS)[number];

/** The merged code no longer has the problem, whatever became of the thread. */
export const FIXED = `(f.state='fixed' OR coalesce(f.solved<>'no',false))`;
const REJECTED = "f.answer IN ('wrong','intended','minor')";
const RETRACTED = "f.state='dismissed' AND f.settled_by='review'";
/** What people wrote says more than a reaction, and the code more than either. */
export const OUTCOME = `CASE WHEN ${FIXED} THEN 'fixed'
  WHEN ${REJECTED} OR ${RETRACTED} THEN 'rejected'
  WHEN f.answer IN ('agreed','later') THEN 'agreed'
  WHEN r.ended='closed' THEN 'closed'
  WHEN r.ended IS NULL THEN CASE f.state WHEN 'dismissed' THEN 'resolved' ELSE 'open' END
  WHEN f.solved IS NULL AND r.feedback_at IS NOT NULL THEN 'open'
  WHEN f.bad>f.good THEN 'rejected' WHEN f.good>f.bad THEN 'agreed'
  WHEN f.state='dismissed' THEN 'resolved' ELSE 'ignored' END`;
export const OBJECTION = `CASE WHEN ${OUTCOME}<>'rejected' THEN NULL WHEN ${REJECTED} THEN f.answer
  WHEN ${RETRACTED} THEN 'retracted' ELSE 'thumbs' END`;
export const FINDING = `f.id,f.severity,${OUTCOME} AS outcome,${OBJECTION} AS objection,f.title,
  f.problem,f.fix,f.path,f.line,f.url,f.good,f.bad,f.reactions,f.replies,f.because,
  f.created_at AS "createdAt"`;
const REVIEW = `jsonb_build_object('id',r.id,'provider',r.provider,'project',r.project,
  'number',r.number,'url',r.url,'author',r.author) AS review`;

/**
 * Where to read findings and requests from. Auto review adds the columns for what people made of them
 * the next time it starts. Until then they are empty here, where naming them would be an error that
 * hides all of auto review.
 */
export async function tablesOf(db: Query): Promise<{ findings: string; reviews: string }> {
  const { rows } = await db.query(
    "SELECT 1 FROM pg_attribute WHERE attrelid='findings'::regclass AND attname='solved'",
  );
  if (rows.length) return { findings: "findings", reviews: "reviews" };
  return {
    findings: `(SELECT *,NULL AS model,NULL AS reviewer,NULL AS settled_by,NULL AS solved,
      NULL AS answer,NULL AS because,0 AS replies,
      jsonb_strip_nulls(jsonb_build_object('thumbsup',nullif(good,0),'thumbsdown',nullif(bad,0)))
        AS reactions FROM findings)`,
    reviews: "(SELECT *,NULL AS ended FROM reviews)",
  };
}

const FINDING_ORDER: Record<FindingSort, string> = {
  newest: "f.created_at DESC",
  bad: "f.bad DESC,f.good,f.created_at DESC",
  good: "f.good DESC,f.bad,f.created_at DESC",
};

export function listFindings(
  database: Database,
  {
    text,
    severity,
    outcome,
    sort = "newest",
    skip,
  }: {
    text?: string;
    severity?: Severity;
    outcome?: FindingOutcome;
    sort?: FindingSort;
    skip: number;
  },
): Promise<Listed<FindingRow>> {
  return database.read("reviews", async (db) => {
    const { findings, reviews } = await tablesOf(db);
    const { rows } = await db.query<FindingRow & { total: number }>(
      `SELECT ${FINDING},${REVIEW},count(*) OVER ()::int AS total
       FROM ${findings} f JOIN ${reviews} r ON r.id=f.review_id
       WHERE f.thread IS NOT NULL AND (r.project||' '||f.title||' '||f.path) ILIKE ALL ($1::text[])
         AND ($2::text IS NULL OR f.severity=$2) AND ($3::text IS NULL OR ${OUTCOME}=$3)
         ${sort === "newest" ? "" : `AND f.${sort}>0`}
       ORDER BY ${FINDING_ORDER[sort]},f.id LIMIT ${PAGE} OFFSET $4`,
      [patterns(text), severity ?? null, outcome ?? null, skip],
    );
    return listOf(rows);
  });
}

/** What the findings can be told apart by. Who opened the request is not among it on purpose. */
export const SEGMENTS = ["severity", "project", "model", "reviewer"] as const;
export type SegmentBy = (typeof SEGMENTS)[number];

/** Findings of merged requests, and how each ended. */
export interface Tally extends Record<Ending, number> {
  findings: number;
  /** The merged requests that they are on. */
  requests: number;
  /** Findings with more thumbs up than down, or the other way around. */
  liked: number;
  disliked: number;
  /** Findings that got any emoji, and those that got an answer. */
  reacted: number;
  answered: number;
}

export interface FeedbackWeek extends Tally {
  /** The Monday, as `2026-01-31`. */
  week: string;
}

export interface FeedbackSegment extends Tally {
  /** Null: it was written before auto review kept this. */
  key: string | null;
  /** When the first finding of it was written. */
  since: Date;
}

export interface Feedback {
  /** By the week in which the requests were merged. The current one is the last. */
  weeks: FeedbackWeek[];
  /** The same number of weeks before these. */
  before: Tally;
  /** Findings on open requests, and those that are not looked at yet. */
  waiting: number;
  segments: Listed<FeedbackSegment>;
  objections: { objection: Objection; findings: number }[];
  /** The latest that were turned down. */
  rejected: FindingRow[];
  reactions: { name: string; count: number }[];
  /** Thumbs on the overview comments of the same requests. */
  overviews: { good: number; bad: number };
  /** What one can choose from. The latest is first. */
  models: string[];
  /** Versions of what the reviewer is told, and when each wrote its first finding. */
  reviewers: { version: string; since: Date }[];
}

/** So many of the largest segments, and so many examples. */
const LARGEST = 25;
const EXAMPLES = 5;

const TALLY = `count(*)::int AS findings,count(DISTINCT m.review_id)::int AS requests,
  ${(["fixed", "agreed", "resolved", "ignored", "rejected"] satisfies Ending[])
    .map((ending) => `(count(*) FILTER (WHERE m.outcome='${ending}'))::int AS ${ending}`)
    .join(",")},
  (count(*) FILTER (WHERE m.good>m.bad))::int AS liked,
  (count(*) FILTER (WHERE m.bad>m.good))::int AS disliked,
  (count(*) FILTER (WHERE m.reactions<>'{}'))::int AS reacted,
  (count(*) FILTER (WHERE m.replies>0))::int AS answered`;

const emptyTally = (): Tally => ({
  findings: 0,
  requests: 0,
  fixed: 0,
  agreed: 0,
  resolved: 0,
  ignored: 0,
  rejected: 0,
  liked: 0,
  disliked: 0,
  reacted: 0,
  answered: 0,
});

/**
 * How people took what auto review wrote. Only merged requests count, by the week of the merge: before
 * that nobody can tell whether a finding is fixed, and the latest weeks would always look bad.
 */
export function feedback(
  database: Database,
  {
    weeks,
    zone,
    by = "severity",
    text,
    severity,
    model,
    reviewer,
  }: {
    weeks: number;
    zone: string;
    by?: SegmentBy;
    /** Part of the name of a repository. The whole name means only that one. */
    text?: string;
    severity?: Severity;
    model?: string;
    reviewer?: string;
  },
): Promise<Feedback> {
  return database.read("reviews", async (db) => {
    const { findings, reviews } = await tablesOf(db);
    const posted = `${findings} f JOIN ${reviews} r ON r.id=f.review_id WHERE f.thread IS NOT NULL`;
    const chosen = `${posted} AND ($1::text IS NULL OR f.severity=$1)
      AND ($2::text IS NULL OR f.model=$2) AND ($3::text IS NULL OR f.reviewer=$3)
      AND CASE WHEN EXISTS (SELECT FROM reviews WHERE project=$4) THEN r.project=$4
        ELSE r.project ILIKE ALL ($5::text[]) END`;
    // The columns are named one by one: both tables have an ID, and thumbs.
    const ended = `SELECT f.id,f.review_id,f.severity,f.model,f.reviewer,f.good,f.bad,f.reactions,
        f.replies,f.created_at,r.provider,r.project_id,r.project,r.closed_at,
        r.good AS overview_good,r.bad AS overview_bad,${OUTCOME} AS outcome,
        ${OBJECTION} AS objection,date_trunc('week',r.closed_at AT TIME ZONE $7) AS week
      FROM ${chosen} AND r.ended='merged' AND ${OUTCOME}<>'open'`;
    const monday = "date_trunc('week',now() AT TIME ZONE $7)";
    const since = (count: string) => `${monday}-make_interval(weeks => ${count}-1)`;
    const merged = `(${ended}) m WHERE m.week>=${since("$6::int")}`;
    const which = [severity ?? null, model ?? null, reviewer ?? null, text ?? null, patterns(text)];
    const read = async <T extends object>(sql: string) =>
      (await db.query<T>(sql, [...which, weeks, zone])).rows;

    const all = await read<FeedbackWeek>(
      `SELECT to_char(w,'YYYY-MM-DD') AS week,m.* FROM generate_series(${since("2*$6::int")},${monday},
           interval '1 week') AS w
         LEFT JOIN (SELECT m.week AS monday,${TALLY} FROM (${ended}) m GROUP BY 1) m ON m.monday=w
       ORDER BY w`,
    );
    const counted = all.map((row): FeedbackWeek => {
      const tally = emptyTally();
      for (const name of Object.keys(tally) as (keyof Tally)[]) tally[name] = row[name] ?? 0;
      return { ...tally, week: row.week };
    });
    const before = emptyTally();
    for (const week of counted.slice(0, weeks))
      for (const name of Object.keys(before) as (keyof Tally)[]) before[name] += week[name];

    const { rows: open } = await db.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM ${chosen} AND ${OUTCOME}='open'`,
      which,
    );
    // A repository keeps its number when it is renamed.
    const key = by === "project" ? "max(m.project)" : `m.${by}`;
    const segments = await read<FeedbackSegment & { total: number }>(
      `SELECT ${key} AS key,min(m.created_at) AS since,${TALLY},count(*) OVER ()::int AS total
       FROM ${merged} GROUP BY ${by === "project" ? "m.provider,m.project_id" : key}
       ORDER BY ${
         by === "severity"
           ? "array_position(ARRAY['high','medium','low'],m.severity)"
           : by === "project"
             ? "findings DESC,key"
             : "since DESC,key"
       } LIMIT ${LARGEST}`,
    );
    const objections = await read<Feedback["objections"][number]>(
      `SELECT m.objection,count(*)::int AS findings FROM ${merged} AND m.objection IS NOT NULL
       GROUP BY 1 ORDER BY 2 DESC,1`,
    );
    const rejected = await read<FindingRow>(
      `SELECT ${FINDING},${REVIEW} FROM (SELECT m.id FROM ${merged} AND m.objection IS NOT NULL
           ORDER BY m.closed_at DESC,m.id LIMIT ${EXAMPLES}) m
         JOIN ${findings} f USING (id) JOIN ${reviews} r ON r.id=f.review_id
       ORDER BY r.closed_at DESC,f.id`,
    );
    const reactions = await read<Feedback["reactions"][number]>(
      `SELECT name,sum(given::int)::int AS count
       FROM (SELECT m.reactions FROM ${merged}) m,jsonb_each_text(m.reactions) AS e(name,given)
       GROUP BY 1 ORDER BY 2 DESC,1`,
    );
    const [overviews] = await read<Feedback["overviews"]>(
      `SELECT coalesce(sum(good),0)::int AS good,coalesce(sum(bad),0)::int AS bad
       FROM (SELECT DISTINCT m.review_id,m.overview_good AS good,m.overview_bad AS bad
         FROM ${merged}) o`,
    );
    const { rows: known } = await db.query<{ model: string; reviewer: string; since: Date }>(
      `SELECT f.model,f.reviewer,min(f.created_at) AS since FROM ${posted} AND f.model IS NOT NULL
       GROUP BY 1,2 ORDER BY 3 DESC`,
    );
    const versions = new Map(known.map(({ reviewer, since }) => [reviewer, since]));
    return {
      weeks: counted.slice(weeks),
      before,
      waiting: open[0]!.waiting,
      segments: listOf(segments),
      objections,
      rejected,
      reactions,
      overviews: overviews!,
      models: [...new Set(known.map(({ model }) => model))],
      reviewers: [...versions].map(([version, since]) => ({ version, since })),
    };
  });
}

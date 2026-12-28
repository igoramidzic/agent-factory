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
  /** The model that wrote it. Null: auto review did not keep that yet. */
  model: string | null;
  createdAt: Date;
}

export interface FindingRow extends Finding {
  review: ReviewedRequest;
}

export interface FindingList extends Listed<FindingRow> {
  /** All that wrote a finding. The latest is first. */
  models: string[];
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
  f.problem,f.fix,f.path,f.line,f.url,f.good,f.bad,f.reactions,f.replies,f.because,f.model,
  f.created_at AS "createdAt"`;
const REVIEW = `jsonb_build_object('id',r.id,'provider',r.provider,'project',r.project,
  'number',r.number,'url',r.url,'author',r.author) AS review`;

/**
 * Where to read findings and requests from. Auto review adds the columns for what people made of them
 * the next time it starts. Until then they are empty here, where naming them would be an error that
 * hides all of auto review.
 */
export async function tablesOf(db: Query): Promise<{ findings: string; reviews: string }> {
  const { rows } = await db.query<{ settled: boolean; named: boolean }>(
    `SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid='findings'::regclass
         AND attname='solved') AS settled,
       EXISTS (SELECT FROM pg_attribute WHERE attrelid='reviews'::regclass
         AND attname='model') AS named`,
  );
  const { settled, named } = rows[0]!;
  if (named) return { findings: "findings", reviews: "reviews" };
  if (settled) return { findings: "findings", reviews: "(SELECT *,NULL AS model FROM reviews)" };
  return {
    findings: `(SELECT *,NULL AS model,NULL AS reviewer,NULL AS settled_by,NULL AS solved,
      NULL AS answer,NULL AS because,0 AS replies,
      jsonb_strip_nulls(jsonb_build_object('thumbsup',nullif(good,0),'thumbsdown',nullif(bad,0)))
        AS reactions FROM findings)`,
    reviews: "(SELECT *,NULL AS ended,NULL AS model FROM reviews)",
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
    model,
    sort = "newest",
    skip,
  }: {
    text?: string;
    severity?: Severity;
    outcome?: FindingOutcome;
    model?: string;
    sort?: FindingSort;
    skip: number;
  },
): Promise<FindingList> {
  return database.read("reviews", async (db) => {
    const { findings, reviews } = await tablesOf(db);
    const { rows } = await db.query<FindingRow & { total: number }>(
      `SELECT ${FINDING},${REVIEW},count(*) OVER ()::int AS total
       FROM ${findings} f JOIN ${reviews} r ON r.id=f.review_id
       WHERE f.thread IS NOT NULL AND (r.project||' '||f.title||' '||f.path) ILIKE ALL ($1::text[])
         AND ($2::text IS NULL OR f.severity=$2) AND ($3::text IS NULL OR ${OUTCOME}=$3)
         AND ($5::text IS NULL OR f.model=$5)
         ${sort === "newest" ? "" : `AND f.${sort}>0`}
       ORDER BY ${FINDING_ORDER[sort]},f.id LIMIT ${PAGE} OFFSET $4`,
      [patterns(text), severity ?? null, outcome ?? null, skip, model ?? null],
    );
    const { rows: known } = await db.query<{ model: string }>(
      `SELECT f.model FROM ${findings} f WHERE f.thread IS NOT NULL AND f.model IS NOT NULL
       GROUP BY 1 ORDER BY max(f.created_at) DESC,1`,
    );
    return { ...listOf(rows), models: known.map(({ model }) => model) };
  });
}

/** What the findings can be told apart by. Who opened the request is not among it on purpose. */
export const SEGMENTS = ["model", "severity", "project", "reviewer"] as const;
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

/** What the time is cut into. */
export const FEEDBACK_UNITS = ["day", "week"] as const;
export type FeedbackUnit = (typeof FEEDBACK_UNITS)[number];

export interface FeedbackPeriod extends Tally {
  /** The day, or the Monday of the week, as `2026-01-31`. */
  start: string;
}

export interface FeedbackSegment extends Tally {
  /** Null: it was written before auto review kept this. */
  key: string | null;
  /** When the first finding of it was written, and the last. */
  since: Date;
  until: Date;
}

export interface Feedback {
  unit: FeedbackUnit;
  /** By the day or week in which the requests were merged. The current one is the last. */
  periods: FeedbackPeriod[];
  /** The same number of days or weeks before these. */
  before: Tally;
  /** Findings on open requests, and those that are not looked at yet. */
  waiting: number;
  by: SegmentBy;
  /**
   * Models are over all the time that is kept, whatever time and model is asked for: one rarely
   * follows another within a few weeks, and there has to be one to compare with.
   */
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
 * How people took what auto review wrote. Only merged requests count, by when they were merged: before
 * that nobody can tell whether a finding is fixed, and the latest weeks would always look bad.
 */
export function feedback(
  database: Database,
  {
    last,
    unit,
    zone,
    by = "model",
    text,
    severity,
    model,
    reviewer,
  }: {
    /** So many days or weeks, with the current one. */
    last: number;
    unit: FeedbackUnit;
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
    const chosen = (every: boolean) => `${posted} AND ($1::text IS NULL OR f.severity=$1)
      AND (${every} OR $2::text IS NULL OR f.model=$2) AND ($3::text IS NULL OR f.reviewer=$3)
      AND CASE WHEN EXISTS (SELECT FROM reviews WHERE project=$4) THEN r.project=$4
        ELSE r.project ILIKE ALL ($5::text[]) END`;
    // The columns are named one by one: both tables have an ID, and thumbs.
    const ended = (
      every = false,
    ) => `SELECT f.id,f.review_id,f.severity,f.model,f.reviewer,f.good,f.bad,f.reactions,
        f.replies,f.created_at,r.provider,r.project_id,r.project,r.closed_at,
        r.good AS overview_good,r.bad AS overview_bad,${OUTCOME} AS outcome,
        ${OBJECTION} AS objection,date_trunc('${unit}',r.closed_at AT TIME ZONE $7) AS period
      FROM ${chosen(every)} AND r.ended='merged' AND ${OUTCOME}<>'open'`;
    const current = `date_trunc('${unit}',now() AT TIME ZONE $7)`;
    const since = (count: string) => `${current}-make_interval(${unit}s => ${count}-1)`;
    /** Those of the time that is asked for, or of every time and model. */
    const mergedIn = (every: boolean) =>
      `(${ended(every)}) m WHERE (${every} OR m.period>=${since("$6::int")})`;
    const merged = mergedIn(false);
    const which = [severity ?? null, model ?? null, reviewer ?? null, text ?? null, patterns(text)];
    const read = async <T extends object>(sql: string) =>
      (await db.query<T>(sql, [...which, last, zone])).rows;

    const all = await read<FeedbackPeriod>(
      `SELECT to_char(p,'YYYY-MM-DD') AS start,m.* FROM generate_series(${since("2*$6::int")},
           ${current},interval '1 ${unit}') AS p
         LEFT JOIN (SELECT m.period,${TALLY} FROM (${ended()}) m GROUP BY 1) m ON m.period=p
       ORDER BY p`,
    );
    const counted = all.map((row): FeedbackPeriod => {
      const tally = emptyTally();
      for (const name of Object.keys(tally) as (keyof Tally)[]) tally[name] = row[name] ?? 0;
      return { ...tally, start: row.start };
    });
    const before = emptyTally();
    for (const period of counted.slice(0, last))
      for (const name of Object.keys(before) as (keyof Tally)[]) before[name] += period[name];

    const { rows: open } = await db.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM ${chosen(false)} AND ${OUTCOME}='open'`,
      which,
    );
    // A repository keeps its number when it is renamed.
    const key = by === "project" ? "max(m.project)" : `m.${by}`;
    const segments = await read<FeedbackSegment & { total: number }>(
      `SELECT ${key} AS key,min(m.created_at) AS since,max(m.created_at) AS until,${TALLY},
         count(*) OVER ()::int AS total
       FROM ${mergedIn(by === "model")} GROUP BY ${by === "project" ? "m.provider,m.project_id" : key}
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
      unit,
      periods: counted.slice(last),
      before,
      waiting: open[0]!.waiting,
      by,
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

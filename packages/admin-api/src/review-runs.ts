/**
 * How much auto review does, and what goes wrong with it. A request has one row that every push writes
 * over, so this goes by the history of its tries. Who opened a request is only ever counted.
 */

import type { Provider } from "@af/codebase-index";
import type { Cause } from "./chat-failures";
import type { Tokens } from "./chats";
import type { Database, Query } from "./database";
import { tablesOf } from "./findings";
import { listOf, type Listed } from "./http";
import { startOf, type ReviewedRequest, type ReviewReason, type SeverityCounts } from "./reviews";
import {
  periodOf,
  spanOf,
  spread,
  spreadOf,
  trends,
  type Spread,
  type Spreads,
  type Time,
  type TimeUnit,
} from "./time";

export interface ReviewCounts {
  /** Reviews that wrote something down, and those that had nothing to say. */
  found: number;
  clean: number;
  /** There was nothing new to read, such as after a rebase, so no model was asked. */
  unchanged: number;
  /** It gave up on so many. */
  failed: number;
  findings: SeverityCounts;
  /** Null: none of these reviews has any noted. */
  tokens: Tokens | null;
  /** From the push to the end of the review, in milliseconds. */
  time: Spread;
}

export interface ReviewTotals extends ReviewCounts {
  requests: number;
  repositories: number;
  /** How many opened these requests. */
  people: number;
}

export interface RepositoryUsage {
  provider: Provider;
  project: string;
  requests: number;
  reviews: number;
  failed: number;
  findings: number;
}

/** What became of a request by the time it was merged or closed, or why nothing did. */
export type Covered = "reviewed" | "failed" | ReviewReason;

export interface ReviewUsage {
  unit: TimeUnit;
  periods: (ReviewCounts & { start: string })[];
  totals: ReviewTotals;
  before: ReviewTotals;
  /** The requests that were merged or closed in this time. */
  covered: { what: Covered; requests: number }[];
  /** The busiest ones. */
  repositories: Listed<RepositoryUsage>;
  /** What did the reviews. Null: auto review did not keep that yet. */
  models: {
    model: string | null;
    reviews: number;
    failed: number;
    findings: number;
    tokens: Tokens | null;
    time: Spread;
  }[];
}

/** `recovered`: reviews that were done after a try that failed. */
export interface ReviewOutcomes {
  done: number;
  recovered: number;
  failed: number;
  /** A newer push came while they ran. */
  superseded: number;
}

export interface FailedReview extends ReviewedRequest {
  reason: ReviewReason | null;
  at: Date;
  /** One of its reviews was done since. */
  since: boolean;
}

export interface ReviewFailures {
  unit: TimeUnit;
  periods: (ReviewOutcomes & { start: string })[];
  totals: ReviewOutcomes;
  before: ReviewOutcomes;
  /** By try: a review can have several before it is done or given up. */
  reasons: (Cause & { reason: ReviewReason; gaveUp: number; repositories: number; lastAt: Date })[];
  repositories: Listed<Pick<RepositoryUsage, "provider" | "project" | "failed" | "reviews">>;
  /** What tries used that came to nothing. Null: none has any noted. */
  tokens: { all: number; lost: number } | null;
  /** The last that it gave up on. */
  latest: FailedReview[];
}

const LARGEST = 25;
const LATEST = 10;

/**
 * Where to read the tries from. Auto review adds their table the next time it starts. Until then there
 * is what `reviews` still knows: how the latest one of each request ended.
 */
async function runsOf(db: Query): Promise<string> {
  const { rows } = await db.query<{ kept: boolean }>(
    "SELECT to_regclass('runs') IS NOT NULL AS kept",
  );
  if (rows[0]!.kept) return "runs";
  const { reviews } = await tablesOf(db);
  return `(SELECT r.id,r.id AS review_id,r.status AS outcome,r.reason,r.queued_at,
      ${await startOf(db)} AS started_at,
      CASE r.status WHEN 'done' THEN r.reviewed_at ELSE r.due_at END AS ended_at,r.model,
      CASE r.status WHEN 'done' THEN (SELECT count(*) FROM findings f WHERE f.review_id=r.id
        AND f.thread IS NOT NULL AND f.created_at>=r.reviewed_at-interval '20 minutes') ELSE 0 END
        AS findings,NULL::int AS input_tokens,NULL::int AS cached_tokens,NULL::int AS output_tokens
    FROM ${reviews} r WHERE r.status IN ('done','failed'))`;
}

const when = (condition: string) => `(count(*) FILTER (WHERE ${condition}))::int`;
const DONE = "u.outcome='done'";
/** All tries count for the tokens, whatever came of them. */
const TOKENS = `CASE WHEN count(u.input_tokens)>0 THEN jsonb_build_object(
  'input',coalesce(sum(u.input_tokens),0),'cached',coalesce(sum(u.cached_tokens),0),
  'output',coalesce(sum(u.output_tokens),0)) END AS tokens`;
const TIME = spread(
  "extract(epoch FROM u.ended_at-u.queued_at)*1000",
  "time",
  `FILTER (WHERE ${DONE})`,
);
const COUNTS = `${when(`${DONE} AND u.findings>0`)} AS found,
  ${when(`${DONE} AND u.findings=0`)} AS clean,${when("u.outcome='unchanged'")} AS unchanged,
  ${when("u.outcome='failed'")} AS failed,${TOKENS},${TIME}`;
const ENDED = "u.outcome IN ('done','unchanged','failed')";
const REACHED = `(count(DISTINCT r.id) FILTER (WHERE ${ENDED}))::int AS requests,
  (count(DISTINCT (r.provider,r.project_id)) FILTER (WHERE ${ENDED}))::int AS repositories,
  (count(DISTINCT (r.provider,r.author)) FILTER (WHERE ${ENDED} AND r.author IS NOT NULL))::int
    AS people`;

type Counted = Omit<ReviewCounts, "findings" | "time"> & Spreads<"time">;
type Reached = Pick<ReviewTotals, "requests" | "repositories" | "people">;

const noFindings = (): SeverityCounts => ({ high: 0, medium: 0, low: 0 });

const counts = (row: Counted | undefined, findings: SeverityCounts): ReviewCounts => ({
  found: row?.found ?? 0,
  clean: row?.clean ?? 0,
  unchanged: row?.unchanged ?? 0,
  failed: row?.failed ?? 0,
  findings,
  tokens: row?.tokens ?? null,
  time: spreadOf(row, "time"),
});

export function reviewUsage(database: Database, time: Time): Promise<ReviewUsage> {
  return database.read("reviews", async (db) => {
    const { unit, zone } = time;
    const { since, before, starts } = await spanOf(db, time);
    const runs = `${await runsOf(db)} u JOIN reviews r ON r.id=u.review_id`;
    const { rows } = await db.query<Counted & { period: string }>(
      `SELECT ${periodOf("u.ended_at", unit, "$2")} AS period,${COUNTS} FROM ${runs}
       WHERE u.ended_at>=$1 GROUP BY 1`,
      [since, zone],
    );
    const { rows: written } = await db.query<
      { period: string | null; severity: keyof SeverityCounts } & { count: number }
    >(
      `SELECT CASE WHEN created_at>=$1 THEN ${periodOf("created_at", unit, "$4")} END AS period,
         severity,count(*)::int AS count FROM findings
       WHERE thread IS NOT NULL AND created_at>=$2 AND (created_at<$3 OR created_at>=$1)
       GROUP BY 1,2`,
      [since, before.since, before.until, zone],
    );
    const findings = (belongs: (period: string | null) => boolean) => {
      const sum = noFindings();
      for (const { period, severity, count } of written)
        if (belongs(period)) sum[severity] += count;
      return sum;
    };
    const total = async (from: Date, until: Date | null, found: SeverityCounts) => {
      const { rows } = await db.query<Counted & Reached>(
        `SELECT ${COUNTS},${REACHED} FROM ${runs}
         WHERE u.ended_at>=$1 AND ($2::timestamptz IS NULL OR u.ended_at<$2)`,
        [from, until],
      );
      const { requests, repositories, people } = rows[0]!;
      return { ...counts(rows[0], found), requests, repositories, people };
    };
    const { rows: covered } = await db.query<ReviewUsage["covered"][number]>(
      `SELECT CASE WHEN reviewed_at IS NOT NULL THEN 'reviewed' WHEN status='failed' THEN 'failed'
           WHEN status IN ('queued','running') THEN 'closed' ELSE coalesce(reason,'unknown') END
           AS what,count(*)::int AS requests
       FROM reviews WHERE closed_at>=$1 GROUP BY 1 ORDER BY 2 DESC,1`,
      [since],
    );
    const { rows: repositories } = await db.query<RepositoryUsage & { total: number }>(
      `SELECT r.provider,max(r.project) AS project,count(DISTINCT r.id)::int AS requests,
         ${when("u.outcome<>'failed'")} AS reviews,${when("u.outcome='failed'")} AS failed,
         sum(u.findings)::int AS findings,count(*) OVER ()::int AS total
       FROM ${runs} WHERE u.ended_at>=$1 AND ${ENDED} GROUP BY r.provider,r.project_id
       ORDER BY reviews DESC,2 LIMIT ${LARGEST}`,
      [since],
    );
    const { rows: models } = await db.query<
      Omit<ReviewUsage["models"][number], "time"> & Spreads<"time">
    >(
      `SELECT u.model,${when(DONE)} AS reviews,${when("u.outcome='failed'")} AS failed,
         sum(u.findings)::int AS findings,${TOKENS},${TIME}
       FROM ${runs} WHERE u.ended_at>=$1 AND u.outcome<>'unchanged'
       GROUP BY 1 HAVING ${when(ENDED)}>0 ORDER BY 2 DESC,1`,
      [since],
    );
    return {
      unit,
      periods: starts.map((start) => ({
        start,
        ...counts(
          rows.find(({ period }) => period === start),
          findings((period) => period === start),
        ),
      })),
      totals: await total(
        since,
        null,
        findings((period) => period !== null),
      ),
      before: await total(
        before.since,
        before.until,
        findings((period) => period === null),
      ),
      covered,
      repositories: listOf(repositories),
      models: models.map((row) => ({
        model: row.model,
        reviews: row.reviews,
        failed: row.failed,
        findings: row.findings,
        tokens: row.tokens,
        time: spreadOf(row, "time"),
      })),
    };
  });
}

const FAILED_TRY = "u.outcome IN ('failed','retried')";

export function reviewFailures(database: Database, time: Time): Promise<ReviewFailures> {
  return database.read("reviews", async (db) => {
    const { unit, zone } = time;
    const { since, before, starts } = await spanOf(db, time);
    const table = await runsOf(db);
    const runs = `${table} u JOIN reviews r ON r.id=u.review_id`;
    // The tries of one push share the time at which it got in line.
    const again = `EXISTS (SELECT FROM ${table} o WHERE o.review_id=u.review_id
      AND o.queued_at=u.queued_at AND o.outcome='retried')`;
    const outcomes = `${when(`u.outcome IN ('done','unchanged') AND NOT ${again}`)} AS done,
      ${when(`u.outcome IN ('done','unchanged') AND ${again}`)} AS recovered,
      ${when("u.outcome='failed'")} AS failed,${when("u.outcome='superseded'")} AS superseded`;
    const { rows } = await db.query<ReviewOutcomes & { period: string }>(
      `SELECT ${periodOf("u.ended_at", unit, "$2")} AS period,${outcomes} FROM ${runs}
       WHERE u.ended_at>=$1 GROUP BY 1`,
      [since, zone],
    );
    const { rows: earlier } = await db.query<ReviewOutcomes>(
      `SELECT ${outcomes} FROM ${runs} WHERE u.ended_at>=$1 AND u.ended_at<$2`,
      [before.since, before.until],
    );
    const { rows: reasons } = await db.query<{
      reason: ReviewReason;
      period: string;
      count: number;
      gaveUp: number;
      repository: string;
      lastAt: Date;
    }>(
      `SELECT coalesce(u.reason,'unknown') AS reason,${periodOf("u.ended_at", unit, "$2")} AS period,
         r.provider||' '||r.project_id AS repository,count(*)::int AS count,
         ${when("u.outcome='failed'")} AS "gaveUp",max(u.ended_at) AS "lastAt"
       FROM ${runs} WHERE u.ended_at>=$1 AND ${FAILED_TRY} GROUP BY 1,2,3`,
      [since, zone],
    );
    const { rows: repositories } = await db.query<
      ReviewFailures["repositories"]["rows"][number] & { total: number }
    >(
      `SELECT r.provider,max(r.project) AS project,${when("u.outcome='failed'")} AS failed,
         ${when("u.outcome<>'failed'")} AS reviews,count(*) OVER ()::int AS total
       FROM ${runs} WHERE u.ended_at>=$1 AND ${ENDED} GROUP BY r.provider,r.project_id
       HAVING ${when("u.outcome='failed'")}>0 ORDER BY 3 DESC,2 LIMIT ${LARGEST}`,
      [since],
    );
    const { rows: tokens } = await db.query<{ all: number | null; lost: number | null }>(
      `SELECT sum(u.input_tokens+u.output_tokens)::float8 AS all,
         (sum(u.input_tokens+u.output_tokens) FILTER (WHERE ${FAILED_TRY}
           OR u.outcome='superseded'))::float8 AS lost
       FROM ${runs} WHERE u.ended_at>=$1`,
      [since],
    );
    const { rows: latest } = await db.query<FailedReview>(
      `SELECT r.id,r.provider,r.project,r.number,r.url,r.author,u.reason,u.ended_at AS at,
         coalesce(r.reviewed_at>u.ended_at,false) AS since
       FROM ${runs} WHERE u.ended_at>=$1 AND u.outcome='failed'
       ORDER BY u.ended_at DESC,u.id LIMIT ${LATEST}`,
      [since],
    );
    const periods = starts.map((start) => {
      const row = rows.find(({ period }) => period === start);
      return { start, ...counted(row) };
    });
    const totals = counted(undefined);
    for (const period of periods)
      for (const name of Object.keys(totals) as (keyof ReviewOutcomes)[])
        totals[name] += period[name];
    const { all, lost } = tokens[0]!;
    return {
      unit,
      periods,
      totals,
      before: counted(earlier[0]),
      reasons: trends(
        reasons.map(({ reason, period, count, ...more }) => ({ key: reason, period, count, more })),
        starts,
      ).map(({ key, count, periods, more }) => ({
        reason: key,
        count,
        periods,
        gaveUp: more.reduce((sum, { gaveUp }) => sum + gaveUp, 0),
        repositories: new Set(more.map(({ repository }) => repository)).size,
        lastAt: new Date(Math.max(...more.map(({ lastAt }) => lastAt.getTime()))),
      })),
      repositories: listOf(repositories),
      tokens: all === null ? null : { all, lost: lost ?? 0 },
      latest,
    };
  });
}

const counted = (row: ReviewOutcomes | undefined): ReviewOutcomes => ({
  done: row?.done ?? 0,
  recovered: row?.recovered ?? 0,
  failed: row?.failed ?? 0,
  superseded: row?.superseded ?? 0,
});

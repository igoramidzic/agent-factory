/** Auto review: its line, what became of each request, what it watches and what people made of it. */

import type { Provider } from "@af/codebase-index";
import type { Database } from "./database";
import { NotFound, PAGE, patterns, type Listed } from "./http";

export type ReviewStatus = "queued" | "running" | "done" | "failed" | "skipped";
export type ReviewReason =
  | "draft"
  | "fork"
  | "excluded"
  | "old"
  | "nothing"
  | "unreachable"
  | "no_access"
  | "model"
  | "unknown"
  /** Auto review does not store this one: the request was merged or closed before its turn. */
  | "closed";
export type ScopeProblem = "no_access" | "unreachable";
export type Severity = "high" | "medium" | "low";

/**
 * Where a request stands that is to be reviewed. `reviewing`: a process works on it. `ready`: it is
 * its turn as soon as a process is free. `lost`: its process went away, so it is in line again.
 * `settling`: it waits a moment for another push. `retry`: the last try failed. `held`: auto review
 * cannot get at its group. `unwatched`: its group is no longer chosen.
 */
export type Stage = (typeof STAGES)[number];
const STAGES = ["reviewing", "ready", "lost", "settling", "retry", "held", "unwatched"] as const;

/** A pull or merge request. */
export interface ReviewedRequest {
  id: string;
  provider: Provider;
  project: string;
  number: number;
  url: string;
  author: string | null;
}

export interface QueuedReview extends ReviewedRequest {
  stage: Stage;
  /** Its place in line goes by this. */
  queuedAt: Date;
  /** It does not start before. */
  dueAt: Date;
  /** Tries so far, the one in progress included. */
  attempts: number;
  /** Why the last try failed. */
  reason: ReviewReason | null;
  /** An earlier commit of it was reviewed. */
  again: boolean;
  scope: string;
  scopeProblem: ScopeProblem | null;
  /** When the review in progress began. Null: there is none, or auto review does not store it yet. */
  startedAt: Date | null;
}

export interface ReviewQueue {
  service: ReviewService;
  /** Those that are reviewed now, those in line in their order, and then those that wait. */
  rows: QueuedReview[];
  /** Of all of them. The rows are only the first. */
  stages: Record<Stage, number>;
  /** Since when the first in line could have started. Null: nothing is in line. */
  readySince: Date | null;
  /** Open requests that it gave up on. They wait for their next push. */
  failed: number;
  /** In the last 24 hours. */
  day: { reviewed: number; failed: number; findings: number };
  /** Half of the reviews of the last week were done this many seconds after the push, or sooner. */
  medianSeconds: number | null;
  /** Half of them took this many seconds from their start, or fewer. Null: no start is stored yet. */
  reviewSeconds: number | null;
}

export interface ReviewService {
  /** Whether a process has looked for changes in the last minutes. */
  running: boolean;
  /** When one was last to look. Null: none ever did. */
  lookedAt: Date | null;
  /** There is nothing to look at: nobody chose a repository, or not any more. */
  idle: boolean;
}

export interface SeverityCounts {
  high: number;
  medium: number;
  low: number;
}

export interface ReviewRow extends ReviewedRequest {
  status: ReviewStatus;
  reason: ReviewReason | null;
  /** The request was merged or closed. */
  closed: boolean;
  /** When its latest review ended, or when it was put aside. */
  at: Date;
  /** Seconds from the push to the end of the review. */
  seconds: number | null;
  open: SeverityCounts;
  fixed: number;
  dismissed: number;
  good: number;
  bad: number;
}

export interface Finding {
  id: string;
  severity: Severity;
  state: "open" | "fixed" | "dismissed";
  title: string;
  problem: string;
  fix: string;
  path: string;
  line: number;
  /** Its comment. Null: it was not posted. */
  url: string | null;
  good: number;
  bad: number;
  createdAt: Date;
}

export interface ReviewDetail extends ReviewRow {
  scope: string;
  stage: Stage | null;
  queuedAt: Date;
  dueAt: Date;
  attempts: number;
  /** When its latest run began, which can be over. Null: there was none, or it is not stored yet. */
  startedAt: Date | null;
  closedAt: Date | null;
  headSha: string;
  /** The commit of the last review that was posted. */
  reviewedSha: string | null;
  reviewedAt: Date | null;
  overview: string | null;
  /** Changed files that it did not read: generated or binary, too large, or perhaps secret. */
  omitted: { path: string; why: "kind" | "size" | "protected" }[];
  /** The code host has more changes than it listed. */
  partial: boolean;
  findings: Finding[];
}

export interface Watched {
  service: ReviewService;
  scopes: WatchedScope[];
}

/** A group, project, owner or repository that the settings of auto review name. */
export interface WatchedScope {
  id: string;
  provider: Provider;
  name: string;
  /** Requests that were open before wait for their next push. */
  startedAt: Date;
  problem: ScopeProblem | null;
  /** The settings no longer name it, so nothing in it is reviewed any more. */
  watched: boolean;
  /** The last look that it had, or the one that is due next. */
  checkAt: Date;
  projects: number;
  open: number;
  waiting: number;
  failed: number;
  /** In the last seven days. */
  reviewed: number;
  findings: number;
}

export interface WatchedProject {
  provider: Provider;
  project: string;
  scope: string;
  open: number;
  failed: number;
  reviewed: number;
  findings: number;
  lastAt: Date | null;
}

/** What became of a finding. `left`: its request was closed with it. */
export type FindingOutcome = "fixed" | "dismissed" | "open" | "left";

export interface FindingWeek {
  /** The Monday, as `2026-01-31`. */
  week: string;
  fixed: number;
  dismissed: number;
  open: number;
  left: number;
  good: number;
  bad: number;
}

export interface FindingRow extends Finding {
  outcome: FindingOutcome;
  review: ReviewedRequest;
}

export const REVIEW_FILTERS = ["findings", "clean", "failed", "skipped", "waiting"] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];
export const FINDING_SORTS = ["newest", "bad", "good"] as const;
export type FindingSort = (typeof FINDING_SORTS)[number];
export const SEVERITIES = ["high", "medium", "low"] as const;
export const FINDING_OUTCOMES = ["fixed", "dismissed", "open", "left"] as const;

/** Looks come about once a minute. So long after one was due, nobody is looking. */
const SILENT = "2 minutes";
/** A group whose looks lag this far behind those of the others is no longer in the settings. */
const DROPPED = "10 minutes";
const LINE = 200;

/** Not taken out of the choice. Before auto review writes that down, the column is not there. */
const KEPT = "to_jsonb(c)->>'dropped_at' IS NULL";
/** The groups, and whether anybody still looks at each. */
const SCOPES = `(SELECT c.*,${KEPT} AND check_at>(SELECT max(check_at) FROM scopes)
    -interval '${DROPPED}' AS watched
  FROM scopes c) s`;
const REQUEST = `r.id,r.provider,r.project,r.number,r.url,r.author`;
const STAGE = `CASE WHEN r.closed_at IS NOT NULL OR r.status NOT IN ('queued','running') THEN NULL
  WHEN r.status='running' AND r.lease_until>now() THEN 'reviewing'
  WHEN NOT s.watched THEN 'unwatched' WHEN s.problem IS NOT NULL THEN 'held'
  WHEN r.status='running' THEN 'lost' WHEN r.due_at<=now() THEN 'ready'
  WHEN r.reason IS NOT NULL THEN 'retry' ELSE 'settling' END`;
/** Merged or closed before its turn. It stays as it was, and nobody will review it. */
const MISSED = `(r.closed_at IS NOT NULL AND r.status IN ('queued','running'))`;
/** One whose process went away is back in line. */
const STATUS = `CASE WHEN ${MISSED} THEN 'skipped'
  WHEN r.status='running' AND r.lease_until<=now() THEN 'queued' ELSE r.status END`;
/** A review that ended says when. The others were put aside when they became due. */
const AT = `CASE WHEN r.status='done' THEN r.reviewed_at WHEN ${MISSED} THEN r.closed_at
  ELSE r.due_at END`;
const FOUND = `CROSS JOIN LATERAL (SELECT
    (count(*) FILTER (WHERE f.state='open' AND f.severity='high'))::int AS high,
    (count(*) FILTER (WHERE f.state='open' AND f.severity='medium'))::int AS medium,
    (count(*) FILTER (WHERE f.state='open' AND f.severity='low'))::int AS low,
    (count(*) FILTER (WHERE f.state='fixed'))::int AS fixed,
    (count(*) FILTER (WHERE f.state='dismissed'))::int AS dismissed,
    coalesce(sum(f.good),0)::int AS good,coalesce(sum(f.bad),0)::int AS bad
  FROM findings f WHERE f.review_id=r.id) f`;
const ROW = `${REQUEST},${STATUS} AS status,
  CASE WHEN ${MISSED} THEN 'closed' ELSE r.reason END AS reason,r.closed_at IS NOT NULL AS closed,${AT} AS at,
  CASE WHEN r.status='done' THEN extract(epoch FROM r.reviewed_at-r.queued_at)::int END AS seconds,
  jsonb_build_object('high',f.high,'medium',f.medium,'low',f.low) AS open,
  f.fixed,f.dismissed,f.good+r.good AS good,f.bad+r.bad AS bad`;
const OUTCOME = `CASE WHEN f.state<>'open' THEN f.state WHEN r.closed_at IS NULL THEN 'open'
  ELSE 'left' END`;
const FINDING = `f.id,f.severity,f.state,f.title,f.problem,f.fix,f.path,f.line,f.url,f.good,f.bad,
  f.created_at AS "createdAt"`;

type Query = Parameters<Parameters<Database["read"]>[1]>[0];

/**
 * When the latest run of a review began. Auto review adds the column the next time it starts. Until
 * then this is null, where naming the column would be an error that hides all of auto review.
 */
async function startOf(db: Query): Promise<string> {
  const { rows } = await db.query(
    "SELECT 1 FROM pg_attribute WHERE attrelid='reviews'::regclass AND attname='started_at'",
  );
  return rows.length ? "r.started_at" : "NULL::timestamptz";
}

async function service(db: Query): Promise<ReviewService> {
  // A look that is over sets the time of the next one, a minute ahead.
  const { rows } = await db.query<ReviewService>(
    `SELECT coalesce(max(check_at)>now()-interval '${SILENT}',false) AS running,
       -- The least of nothing and now would be now.
       CASE WHEN count(*)>0 THEN least(max(check_at),now()) END AS "lookedAt",
       count(*) FILTER (WHERE ${KEPT})=0 AS idle FROM scopes c`,
  );
  return rows[0]!;
}

export function reviewQueue(database: Database): Promise<ReviewQueue> {
  return database.read("reviews", async (db) => {
    const start = await startOf(db);
    const waiting = `FROM reviews r JOIN ${SCOPES} ON s.id=r.scope_id
      WHERE r.closed_at IS NULL AND r.status IN ('queued','running')`;
    const { rows: stages } = await db.query<{ stage: Stage; count: number; since: Date }>(
      `SELECT ${STAGE} AS stage,count(*)::int AS count,min(greatest(r.due_at,r.lease_until)) AS since
       ${waiting} GROUP BY 1`,
    );
    const { rows } = await db.query<QueuedReview>(
      `SELECT * FROM (SELECT ${REQUEST},${STAGE} AS stage,r.queued_at AS "queuedAt",
           r.due_at AS "dueAt",r.attempts,r.reason,r.reviewed_at IS NOT NULL AS again,
           s.name AS scope,s.problem AS "scopeProblem",
           CASE WHEN r.lease_until>now() THEN ${start} END AS "startedAt" ${waiting}) q
       ORDER BY CASE stage WHEN 'reviewing' THEN 0 WHEN 'ready' THEN 1 WHEN 'lost' THEN 1
           WHEN 'settling' THEN 2 WHEN 'retry' THEN 2 ELSE 3 END,
         CASE WHEN stage IN ('settling','retry') THEN "dueAt" ELSE "queuedAt" END,id
       LIMIT ${LINE}`,
    );
    const { rows: sums } = await db.query<
      ReviewQueue["day"] & Pick<ReviewQueue, "medianSeconds" | "reviewSeconds"> & { gaveUp: number }
    >(
      `SELECT (count(*) FILTER (WHERE status='failed' AND closed_at IS NULL))::int AS "gaveUp",
         (count(*) FILTER (WHERE status='failed' AND due_at>now()-interval '1 day'))::int AS failed,
         (count(*) FILTER (WHERE reviewed_at>now()-interval '1 day'))::int AS reviewed,
         (SELECT count(*) FROM findings WHERE thread IS NOT NULL
           AND created_at>now()-interval '1 day')::int AS findings,
         (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM reviewed_at-queued_at))
           FILTER (WHERE status='done' AND reviewed_at>now()-interval '7 days'))::int
           AS "medianSeconds",
         (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM reviewed_at-${start}))
           FILTER (WHERE status='done' AND reviewed_at>now()-interval '7 days'))::int
           AS "reviewSeconds"
       FROM reviews r`,
    );
    const { gaveUp, medianSeconds, reviewSeconds, ...day } = sums[0]!;
    return {
      service: await service(db),
      stages: Object.fromEntries(
        STAGES.map((stage) => [stage, stages.find((row) => row.stage === stage)?.count ?? 0]),
      ) as Record<Stage, number>,
      readySince: stages.find(({ stage }) => stage === "ready")?.since ?? null,
      rows,
      failed: gaveUp,
      ...{ day, medianSeconds, reviewSeconds },
    };
  });
}

const FILTERS: Record<ReviewFilter, string> = {
  findings: `r.status='done' AND EXISTS (SELECT FROM findings WHERE review_id=r.id AND state='open')`,
  clean: `r.status='done'
    AND NOT EXISTS (SELECT FROM findings WHERE review_id=r.id AND state='open')`,
  failed: `r.status='failed'`,
  skipped: `(r.status='skipped' OR ${MISSED})`,
  waiting: `r.status IN ('queued','running') AND r.closed_at IS NULL`,
};

export function listReviews(
  database: Database,
  {
    text,
    filter,
    project,
    open,
    skip,
  }: { text?: string; filter?: ReviewFilter; project?: string; open: boolean; skip: number },
): Promise<Listed<ReviewRow>> {
  return database.read("reviews", async (db) => {
    const { rows } = await db.query<ReviewRow & { total: number }>(
      `SELECT ${ROW},r.total FROM (SELECT r.*,count(*) OVER ()::int AS total FROM reviews r
         WHERE (r.project||' '||r.number||' '||coalesce(r.author,'')) ILIKE ALL ($1::text[])
           AND ($2::text IS NULL OR r.project=$2) AND (NOT $3 OR r.closed_at IS NULL)
           AND ${filter ? FILTERS[filter] : "true"}
         ORDER BY ${AT} DESC,r.id LIMIT ${PAGE} OFFSET $4) r ${FOUND}
       ORDER BY ${AT} DESC,r.id`,
      [patterns(text), project ?? null, open, skip],
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...row }) => row) };
  });
}

export function describeReview(database: Database, id: string): Promise<ReviewDetail> {
  return database.read("reviews", async (db) => {
    const { rows } = await db.query<Omit<ReviewDetail, "findings">>(
      `SELECT ${ROW},s.name AS scope,${STAGE} AS stage,r.queued_at AS "queuedAt",
         r.due_at AS "dueAt",r.attempts,${await startOf(db)} AS "startedAt",
         r.closed_at AS "closedAt",r.head_sha AS "headSha",r.reviewed_sha AS "reviewedSha",
         r.reviewed_at AS "reviewedAt",r.overview,r.omitted,r.partial
       FROM reviews r JOIN ${SCOPES} ON s.id=r.scope_id ${FOUND} WHERE r.id=$1`,
      [id],
    );
    if (!rows[0])
      throw new NotFound(
        "Auto review does not know this request. Requests are forgotten half a year after they were closed.",
      );
    const { rows: findings } = await db.query<Finding>(
      `SELECT ${FINDING} FROM findings f WHERE f.review_id=$1
       ORDER BY f.state<>'open',array_position(ARRAY['high','medium','low'],f.severity),
         f.created_at,f.position`,
      [id],
    );
    return { ...rows[0], findings };
  });
}

/** What auto review was told to look at, with what it found there. */
export function watched(database: Database): Promise<Watched> {
  return database.read("reviews", async (db) => {
    const { rows } = await db.query<WatchedScope>(
      `SELECT s.id,s.provider,s.name,s.started_at AS "startedAt",s.problem,s.watched,
         s.check_at AS "checkAt",r.*,coalesce(f.findings,0) AS findings
       FROM ${SCOPES} CROSS JOIN LATERAL (SELECT count(DISTINCT project_id)::int AS projects,
           (count(*) FILTER (WHERE closed_at IS NULL))::int AS open,
           (count(*) FILTER (WHERE closed_at IS NULL AND status IN ('queued','running')))::int
             AS waiting,
           (count(*) FILTER (WHERE closed_at IS NULL AND status='failed'))::int AS failed,
           (count(*) FILTER (WHERE reviewed_at>now()-interval '7 days'))::int AS reviewed
         FROM reviews WHERE scope_id=s.id) r
       LEFT JOIN (SELECT r.scope_id,count(*)::int AS findings FROM findings f
           JOIN reviews r ON r.id=f.review_id
         WHERE f.thread IS NOT NULL AND f.created_at>now()-interval '7 days' GROUP BY 1) f
         ON f.scope_id=s.id
       ORDER BY s.watched DESC,s.problem IS NULL,s.provider,s.name`,
    );
    return { service: await service(db), scopes: rows };
  });
}

export function watchedProjects(
  database: Database,
  { scope, text, skip }: { scope?: string; text?: string; skip: number },
): Promise<Listed<WatchedProject>> {
  return database.read("reviews", async (db) => {
    const { rows } = await db.query<WatchedProject & { total: number }>(
      `SELECT r.provider,max(r.project) AS project,max(s.name) AS scope,
         (count(*) FILTER (WHERE r.closed_at IS NULL))::int AS open,
         (count(*) FILTER (WHERE r.closed_at IS NULL AND r.status='failed'))::int AS failed,
         (count(*) FILTER (WHERE r.reviewed_at>now()-interval '7 days'))::int AS reviewed,
         coalesce(sum(f.findings),0)::int AS findings,max(r.reviewed_at) AS "lastAt",
         count(*) OVER ()::int AS total
       FROM reviews r JOIN scopes s ON s.id=r.scope_id
         LEFT JOIN (SELECT review_id,count(*) AS findings FROM findings WHERE thread IS NOT NULL
           AND created_at>now()-interval '7 days' GROUP BY 1) f ON f.review_id=r.id
       WHERE r.project ILIKE ALL ($1::text[]) AND ($2::uuid IS NULL OR r.scope_id=$2)
       GROUP BY r.provider,r.project_id
       ORDER BY max(r.reviewed_at) DESC NULLS LAST,2 LIMIT ${PAGE} OFFSET $3`,
      [patterns(text), scope ?? null, skip],
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...row }) => row) };
  });
}

/** What became of the findings of each week. The current week is the last. */
export function findingWeeks(
  database: Database,
  { weeks, zone }: { weeks: number; zone: string },
): Promise<FindingWeek[]> {
  return database.read("reviews", async (db) => {
    const { rows } = await db.query<FindingWeek>(
      `SELECT to_char(w,'YYYY-MM-DD') AS week,
         (count(*) FILTER (WHERE f.outcome='fixed'))::int AS fixed,
         (count(*) FILTER (WHERE f.outcome='dismissed'))::int AS dismissed,
         (count(*) FILTER (WHERE f.outcome='open'))::int AS open,
         (count(*) FILTER (WHERE f.outcome='left'))::int AS left,
         coalesce(sum(f.good),0)::int AS good,coalesce(sum(f.bad),0)::int AS bad
       FROM generate_series(date_trunc('week',now() AT TIME ZONE $2)-make_interval(weeks => $1-1),
           date_trunc('week',now() AT TIME ZONE $2),interval '1 week') AS w
         LEFT JOIN (SELECT ${OUTCOME} AS outcome,f.good,f.bad,
             date_trunc('week',f.created_at AT TIME ZONE $2) AS week
           FROM findings f JOIN reviews r ON r.id=f.review_id WHERE f.thread IS NOT NULL) f
           ON f.week=w
       GROUP BY w ORDER BY w`,
      [weeks, zone],
    );
    return rows;
  });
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
    const { rows } = await db.query<
      Finding & { outcome: FindingOutcome; review: ReviewedRequest; total: number }
    >(
      `SELECT ${FINDING},${OUTCOME} AS outcome,jsonb_build_object('id',r.id,'provider',r.provider,
           'project',r.project,'number',r.number,'url',r.url,'author',r.author) AS review,
         count(*) OVER ()::int AS total
       FROM findings f JOIN reviews r ON r.id=f.review_id
       WHERE f.thread IS NOT NULL AND (r.project||' '||f.title||' '||f.path) ILIKE ALL ($1::text[])
         AND ($2::text IS NULL OR f.severity=$2) AND ($3::text IS NULL OR ${OUTCOME}=$3)
         ${sort === "newest" ? "" : `AND f.${sort}>0`}
       ORDER BY ${FINDING_ORDER[sort]},f.id LIMIT ${PAGE} OFFSET $4`,
      [patterns(text), severity ?? null, outcome ?? null, skip],
    );
    return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...row }) => row) };
  });
}

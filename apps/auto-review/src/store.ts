import { randomUUID } from "node:crypto";
import type { ModelUsage } from "@af/core";
import { type Db, transaction } from "@af/db/connection";
import type pg from "pg";
import type { ChangedRequest, CommentPlace, Progress, RequestFeedback, ReviewHost } from "./host";
import { LEASE_SECONDS } from "./lease";
import type { FindingState, OmittedFile } from "./notes";
import {
  nextStep,
  type KnownReview,
  type Rating,
  type ReviewReason,
  type ReviewStatus,
} from "./queue";
import type { NewFinding } from "./reviewer";

/** A look that says nothing for this long was lost, and another may start. */
const LOOK_MINUTES = 5;
/** After a push, for its host to work out the change. A later push ends the review anyway. */
const SETTLE_SECONDS = 5;
/**
 * What a new group lists of the time before it. Its projects can have been watched one by one until
 * a moment ago, and a push to a known request must not get lost.
 */
const OVERLAP_MINUTES = 5;
/** After a longer pause, reviews start afresh in place of catching up. */
const PAUSE_DAYS = 3;
/** How long people's reactions are read after a request was closed, and how long it is kept. */
const FEEDBACK_DAYS = 7;
const CLOSED_DAYS = 180;

type Provider = ReviewHost["provider"];
/** `no_access`: the host refuses the account. `unreachable`: it did not answer. */
export type ScopeProblem = "no_access" | "unreachable";

/** One look at what changed in a group, project, owner or repository. */
export interface RequestsLook {
  id: string;
  claim: string;
  provider: Provider;
  name: string;
  since: Date;
}

/** A finding with the place in the change that its comment goes to. */
export type PlacedFinding = Omit<NewFinding, "at"> & { place: CommentPlace | null };

export interface StoredFinding extends PlacedFinding {
  id: string;
  state: FindingState;
  thread: string | null;
  url: string | null;
  resolved: boolean;
}

/** One review in progress, as its row was when it started. */
export interface ReviewRun {
  id: string;
  claim: string;
  provider: Provider;
  project: string;
  number: number;
  author: string | null;
  headSha: string;
  queuedAt: Date;
  startedAt: Date;
  /** Reviewed only if its commit was pushed after this. */
  pushedAfter: Date | null;
  foundSha: string | null;
  reviewedSha: string | null;
  attempts: number;
  overview: string | null;
  omitted: OmittedFile[];
  partial: boolean;
  digests: Record<string, string>;
  summaryNote: string | null;
  /** The reaction to its request that an earlier run or this one gave. */
  progress: Progress | null;
}

/** What one try did, however it ended. */
export interface RunTally {
  usage: ModelUsage;
  /** The findings that it posted. */
  findings: number;
  /** The change was the same as at its last review, so no model read it. */
  unchanged: boolean;
  /** What reads for it. */
  model: string;
}
export const newTally = (model: string): RunTally => ({
  usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
  findings: 0,
  unchanged: false,
  model,
});
type RunOutcome = "done" | "unchanged" | "failed" | "retried" | "superseded";

/** What one review found, before any of it is posted. */
export interface FoundByReview {
  overview: string;
  omitted: OmittedFile[];
  partial: boolean;
  digests: Record<string, string>;
  findings: PlacedFinding[];
  settled: { id: string; state: FindingState }[];
  /**
   * What wrote the findings: the model, and what identifies the instructions that it had. Null: there
   * was nothing new for a model to read.
   */
  model: string | null;
  reviewer: string;
}

/** A request whose comments people may have reacted to. */
export interface FeedbackLook {
  id: string;
  /** Tells whether a review came in between. */
  claim: string;
  provider: Provider;
  project: string;
  number: number;
  author: string | null;
  summaryNote: string | null;
  /** The commit of its last review. */
  reviewedSha: string | null;
}
/** How people took the findings of a request, as far as that is known, and how many reacted. */
export interface RequestOutcome {
  findings: number;
  fixed: number;
  agreed: number;
  rejected: number;
  good: number;
  bad: number;
  ended: RequestFeedback["ended"];
}
/** What people made of one finding, by the thread of its comment. */
export interface ThreadFeedback extends Rating {
  id: string;
  resolved: boolean;
  /** How often people answered. */
  replies: number;
}

/** A finding of a merged request of which nobody knows yet what became of it. */
export interface UnsettledFinding extends StoredFinding {
  thread: string;
  /** Nothing was pushed after a review had last found it open. */
  untouched: boolean;
}
/** What the merged code did about a finding, and what people said about it. */
export interface Settled {
  id: string;
  solved: "suggestion" | "code" | "no";
  answer: Answer | null;
  because: string | null;
}

/**
 * What people can say about a finding. `agreed`: it is right. `later`: it is, and is left for another
 * time. `wrong`: it is not so. `intended`: it is so, and is meant to be. `minor`: it is not worth a
 * change. `other`: none of these, such as a question.
 */
export const ANSWERS = ["agreed", "later", "wrong", "intended", "minor", "other"] as const;
export type Answer = (typeof ANSWERS)[number];

const FINDING = `id,severity,state,title,problem,fix,path,line,place,replacement,thread,url,resolved`;

/** What is reviewed, where each request stands, and what was found in it. */
export class ReviewStore {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Takes up what is to be watched. Only what has one of these IDs is looked at and reviewed. The
   * requests that are known there come along, whatever they were watched as part of before.
   */
  async open(scopes: { provider: Provider; name: string }[]): Promise<string[]> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO scopes AS s(provider,name,changed_since)
       SELECT provider,name,now()-make_interval(mins => $3)
       FROM jsonb_to_recordset($1::jsonb) AS t(provider text, name text) ORDER BY provider,name
       ON CONFLICT (provider,name) DO UPDATE SET dropped_at=NULL,
         started_at=CASE WHEN s.changed_since<now()-make_interval(days => $2) THEN now()
           ELSE s.started_at END,
         changed_since=CASE WHEN s.changed_since<now()-make_interval(days => $2) THEN now()
           ELSE s.changed_since END
       RETURNING id`,
        [JSON.stringify(scopes), PAUSE_DAYS, OVERLAP_MINUTES],
      );
      const ids = rows.map(({ id }) => id);
      await db.query(
        "UPDATE scopes SET dropped_at=now() WHERE dropped_at IS NULL AND NOT id=ANY($1::uuid[])",
        [ids],
      );
      await db.query(
        `UPDATE reviews r SET scope_id=s.id FROM scopes s
         WHERE s.id=ANY($1::uuid[]) AND NOT r.scope_id=ANY($1::uuid[]) AND s.provider=r.provider
           AND starts_with(lower(r.project)||'/',lower(s.name)||'/')`,
        [ids],
      );
      return ids;
    });
  }

  /** Everything found in a request, by review and then by weight. */
  async findings(reviewId: string): Promise<StoredFinding[]> {
    const { rows } = await this.pool.query<StoredFinding>(
      `SELECT ${FINDING} FROM findings WHERE review_id=$1 ORDER BY created_at,position`,
      [reviewId],
    );
    return rows;
  }

  /**
   * Takes over which threads people resolved or opened again. A finding whose thread someone
   * resolved needs nothing more, whether or not it was fixed.
   */
  async readThreads(
    reviewId: string,
    threads: { id: string; resolved: boolean }[],
    db: Db = this.pool,
  ): Promise<void> {
    await db.query(
      `UPDATE findings f SET resolved=t.resolved,
         state=CASE WHEN NOT t.resolved THEN 'open' WHEN f.state='open' THEN 'dismissed'
           ELSE f.state END,
         settled_by=CASE WHEN NOT t.resolved THEN NULL WHEN f.state='open' THEN 'person'
           ELSE f.settled_by END
       FROM jsonb_to_recordset($2::jsonb) AS t(id text, resolved boolean)
       WHERE f.review_id=$1 AND f.thread=t.id AND f.resolved<>t.resolved`,
      [reviewId, JSON.stringify(threads)],
    );
  }

  /** The next look that is due, held for the caller until it is done or takes too long. */
  async claimLook(scopes: string[]): Promise<RequestsLook | null> {
    const { rows } = await this.pool.query<RequestsLook>(
      `UPDATE scopes SET claim=$1,check_at=now()+make_interval(mins => $2)
       WHERE id=(SELECT id FROM scopes WHERE id=ANY($3::uuid[]) AND check_at<=now()
         ORDER BY check_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id,claim,provider,name,changed_since AS since`,
      [randomUUID(), LOOK_MINUTES, scopes],
    );
    return rows[0] ?? null;
  }

  /** Milliseconds until the next look is due. Null: nothing is looked at. */
  async lookDueIn(scopes: string[]): Promise<number | null> {
    const { rows } = await this.pool.query<{ ms: number | null }>(
      `SELECT ceil(extract(epoch FROM min(check_at)-now())*1000)::float8 AS ms
       FROM scopes WHERE id=ANY($1::uuid[])`,
      [scopes],
    );
    return rows[0]!.ms;
  }

  /**
   * Saves what the host lists and ends the look. A new commit puts its request in line and ends
   * the review of the one before it. The next look starts from `since`, in so many seconds.
   */
  async observe(
    look: RequestsLook,
    requests: ChangedRequest[],
    { since, seconds }: { since: Date; seconds: number },
  ): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rows: held } = await db.query<{ startedAt: Date }>(
        `UPDATE scopes SET claim=NULL,problem=NULL,changed_since=$3,
           check_at=now()+make_interval(secs => $4) WHERE id=$1 AND claim=$2
         RETURNING started_at AS "startedAt"`,
        [look.id, look.claim, since, seconds],
      );
      if (!held[0]) return false;
      const { startedAt } = held[0];
      const { rows } = await db.query<KnownReview & { id: string; key: string }>(
        `SELECT r.id,r.project_id||' '||r.number AS key,r.head_sha AS "headSha",r.status,r.reason,
           r.closed_at IS NOT NULL AS closed
         FROM reviews r
         JOIN jsonb_to_recordset($2::jsonb) AS t("projectId" text, number integer)
           ON r.project_id=t."projectId" AND r.number=t.number
         WHERE r.provider=$1 ORDER BY r.id FOR UPDATE OF r`,
        [
          look.provider,
          JSON.stringify(requests.map(({ projectId, number }) => ({ projectId, number }))),
        ],
      );
      const known = new Map(rows.map((row) => [row.key, row]));
      for (const request of requests) {
        const { projectId, project, number, url, author, headSha } = request;
        const before = known.get(`${projectId} ${number}`);
        if (!request.open) {
          if (before && !before.closed)
            await db.query(
              `UPDATE reviews SET closed_at=now(),claim=NULL,lease_until=NULL,
                 status=CASE WHEN status='running' THEN 'queued' ELSE status END,
                 feedback_at=CASE WHEN reviewed_at IS NOT NULL THEN now()+interval '1 hour' END
               WHERE id=$1`,
              [before.id],
            );
          continue;
        }
        const step = nextStep(before, request);
        // Each look lists the last minutes again, so most of it is known.
        if (before)
          await db.query(
            `UPDATE reviews SET scope_id=$2,project=$3,url=$4,author=$5,closed_at=NULL
             WHERE id=$1 AND (closed_at IS NOT NULL
               OR (scope_id,project,url,author) IS DISTINCT FROM ($2,$3,$4,$5))`,
            [before.id, look.id, project, url, author],
          );
        if (before && step)
          await db.query(
            `UPDATE reviews SET head_sha=$2,status=$3,reason=$4,attempts=0,pushed_after=NULL,
               claim=NULL,lease_until=NULL,due_at=now()+make_interval(secs => $5),
               queued_at=CASE WHEN status='queued' THEN queued_at ELSE now() END
             WHERE id=$1`,
            [before.id, headSha, step.status, step.reason, SETTLE_SECONDS],
          );
        else if (step)
          await db.query(
            `INSERT INTO reviews(scope_id,provider,project_id,project,number,url,author,
               head_sha,status,reason,pushed_after,due_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+make_interval(secs => $12))`,
            [
              look.id,
              look.provider,
              projectId,
              project,
              number,
              url,
              author,
              headSha,
              step.status,
              step.reason,
              new Date(request.createdAt) < startedAt ? startedAt : null,
              SETTLE_SECONDS,
            ],
          );
      }
      await db.query(
        "DELETE FROM reviews WHERE scope_id=$1 AND closed_at<now()-make_interval(days => $2)",
        [look.id, CLOSED_DAYS],
      );
      return true;
    });
  }

  /**
   * Ends a look that saw nothing. With a problem, no review starts there until a later look
   * succeeds. True when that problem is new.
   */
  async giveUp(
    { id, claim }: RequestsLook,
    problem: ScopeProblem | null,
    seconds: number,
  ): Promise<boolean> {
    const { rows } = await this.pool.query<{ fresh: boolean }>(
      `UPDATE scopes s SET problem=coalesce($3,s.problem),claim=NULL,
         check_at=now()+make_interval(secs => $4)
       FROM (SELECT id,problem FROM scopes WHERE id=$1 FOR UPDATE) old
       WHERE s.id=old.id AND s.claim=$2 RETURNING old.problem IS DISTINCT FROM s.problem AS fresh`,
      [id, claim, problem, seconds],
    );
    return !!rows[0]?.fresh;
  }

  /** The next review in line, held for the caller while it keeps renewing it. */
  async claimReview(scopes: string[]): Promise<ReviewRun | null> {
    const { rows } = await this.pool.query<ReviewRun>(
      `UPDATE reviews SET status='running',claim=$1,attempts=attempts+1,started_at=now(),
         lease_until=now()+make_interval(secs => $2)
       WHERE id=(
         SELECT r.id FROM reviews r JOIN scopes s ON s.id=r.scope_id
         WHERE s.id=ANY($3::uuid[]) AND s.problem IS NULL AND r.closed_at IS NULL
           AND (r.status='queued' AND r.due_at<=now()
             OR r.status='running' AND r.lease_until<=now())
         ORDER BY r.queued_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
       RETURNING id,claim,provider,project,number,author,head_sha AS "headSha",
         queued_at AS "queuedAt",started_at AS "startedAt",pushed_after AS "pushedAfter",
         found_sha AS "foundSha",reviewed_sha AS "reviewedSha",
         attempts,overview,omitted,partial,digests,summary_note AS "summaryNote",progress`,
      [randomUUID(), LEASE_SECONDS, scopes],
    );
    return rows[0] ?? null;
  }

  /** Milliseconds until the next review in line may start. Null: none waits. */
  async reviewDueIn(scopes: string[]): Promise<number | null> {
    const { rows } = await this.pool.query<{ ms: number | null }>(
      `SELECT ceil(extract(epoch FROM min(r.due_at)-now())*1000)::float8 AS ms
       FROM reviews r JOIN scopes s ON s.id=r.scope_id
       WHERE s.id=ANY($1::uuid[]) AND s.problem IS NULL AND r.closed_at IS NULL
         AND r.status='queued'`,
      [scopes],
    );
    return rows[0]!.ms;
  }

  /** False once the review is over for its holder: its request moved on, or is closed. */
  async renew({ id, claim }: Pick<ReviewRun, "id" | "claim">): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE reviews SET lease_until=now()+make_interval(secs => $3) WHERE id=$1 AND claim=$2`,
      [id, claim, LEASE_SECONDS],
    );
    return !!rowCount;
  }

  /** Remembers the reaction to its request. False once the review is another run's. */
  async showed({ id, claim }: ReviewRun, progress: Progress | null): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE reviews SET progress=$3 WHERE id=$1 AND (claim=$2 OR claim IS NULL)",
      [id, claim, progress],
    );
    return !!rowCount;
  }

  /** Runs the work only while the review is still its holder's. */
  private async holding(run: ReviewRun, work: (db: Db) => Promise<unknown>): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        "SELECT 1 FROM reviews WHERE id=$1 AND claim=$2 FOR UPDATE",
        [run.id, run.claim],
      );
      if (rowCount) await work(db);
      return !!rowCount;
    });
  }

  /**
   * Keeps what a review found before any of it is posted. A run that is cut off after this goes
   * on with it. What an earlier one never posted is gone, because this review looked again.
   */
  async keep(run: ReviewRun, found: FoundByReview): Promise<boolean> {
    return this.holding(run, async (db) => {
      await db.query("DELETE FROM findings WHERE review_id=$1 AND thread IS NULL", [run.id]);
      for (const { id, state } of found.settled)
        await db.query(
          `UPDATE findings SET state=$3,settled_by='review'
           WHERE review_id=$1 AND id=$2 AND state='open'`,
          [run.id, id, state],
        );
      // It has just looked at all that is still open.
      await db.query("UPDATE findings SET seen_sha=$2 WHERE review_id=$1 AND state='open'", [
        run.id,
        run.headSha,
      ]);
      for (const [position, finding] of found.findings.entries()) {
        const { severity, title, problem, fix, path, line, place, replacement } = finding;
        await db.query(
          `INSERT INTO findings(id,review_id,position,severity,title,problem,fix,path,
             line,place,replacement,seen_sha,model,reviewer)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            randomUUID(),
            run.id,
            position,
            severity,
            title,
            problem,
            fix,
            path,
            line,
            place && JSON.stringify(place),
            replacement && JSON.stringify(replacement),
            run.headSha,
            found.model,
            found.reviewer,
          ],
        );
      }
      await db.query(
        `UPDATE reviews SET found_sha=$2,overview=$3,omitted=$4,digests=$5,partial=$6,
           model=coalesce($7,model) WHERE id=$1`,
        [
          run.id,
          run.headSha,
          found.overview,
          JSON.stringify(found.omitted),
          JSON.stringify(found.digests),
          found.partial,
          found.model,
        ],
      );
    });
  }

  /** Remembers the comment of a finding, or that its thread was resolved. */
  async posted(
    run: ReviewRun,
    findingId: string,
    changes: { thread: string; url: string | null } | { resolved: true },
  ): Promise<boolean> {
    return this.holding(run, (db) =>
      "thread" in changes
        ? db.query("UPDATE findings SET thread=$2,url=$3 WHERE id=$1", [
            findingId,
            changes.thread,
            changes.url,
          ])
        : db.query("UPDATE findings SET resolved=true WHERE id=$1", [findingId]),
    );
  }

  /** Ends a review whose findings are all on the request. */
  async finish(run: ReviewRun, summaryNote: string | null, tally: RunTally): Promise<boolean> {
    return this.holding(run, async (db) => {
      await db.query(
        `UPDATE reviews SET status='done',reason=NULL,reviewed_sha=$2,reviewed_at=now(),
           summary_note=$3,attempts=0,claim=NULL,lease_until=NULL,
           feedback_at=now()+interval '1 hour' WHERE id=$1`,
        [run.id, run.headSha, summaryNote],
      );
      await this.record(run, tally.unchanged ? "unchanged" : "done", tally, null, db);
    });
  }

  /** Remembers a try for the reports, whatever becomes of its request. */
  async record(
    run: ReviewRun,
    outcome: RunOutcome,
    { usage, findings, unchanged, model }: RunTally,
    reason: ReviewReason | null = null,
    db: Db = this.pool,
  ): Promise<void> {
    await db.query(
      // A request that is gone needs no report.
      `INSERT INTO runs(review_id,outcome,reason,queued_at,started_at,model,findings,
         input_tokens,cached_tokens,output_tokens)
       SELECT id,$2,$3,$4,$5,$6,$7,$8,$9,$10 FROM reviews WHERE id=$1`,
      [
        run.id,
        outcome,
        reason,
        run.queuedAt,
        run.startedAt,
        unchanged ? null : model,
        findings,
        usage.inputTokens,
        usage.cachedInputTokens,
        usage.outputTokens,
      ],
    );
  }

  /**
   * Ends a review without a result. With `retry` it is tried again after so many seconds. With a tally
   * it counts as a try that failed.
   */
  async stop(
    run: ReviewRun,
    status: Extract<ReviewStatus, "failed" | "skipped">,
    reason: ReviewReason,
    retry?: { seconds: number; counts?: boolean },
    tally?: RunTally,
  ): Promise<boolean> {
    return this.holding(run, async (db) => {
      await db.query(
        `UPDATE reviews SET status=$2,reason=$3,claim=NULL,lease_until=NULL,
           attempts=attempts-$4,due_at=now()+make_interval(secs => $5) WHERE id=$1`,
        [
          run.id,
          retry ? "queued" : status,
          reason,
          retry?.counts === false ? 1 : 0,
          retry?.seconds ?? 0,
        ],
      );
      if (tally) await this.record(run, retry ? "retried" : "failed", tally, reason, db);
    });
  }

  /**
   * The next request whose reactions are to be read: a while after a review and after it was
   * closed, and once a day until a week after that.
   */
  async claimFeedback(scopes: string[]): Promise<FeedbackLook | null> {
    const { rows } = await this.pool.query<FeedbackLook>(
      `UPDATE reviews SET feedback_at=
         CASE WHEN closed_at<now()-make_interval(days => $2) THEN NULL ELSE now()+interval '1 day' END
       WHERE id=(
         SELECT r.id FROM reviews r JOIN scopes s ON s.id=r.scope_id
         WHERE s.id=ANY($1::uuid[]) AND s.problem IS NULL AND r.feedback_at<=now()
         ORDER BY r.feedback_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
       RETURNING id,coalesce(feedback_at::text,'') AS claim,provider,project,number,author,
         summary_note AS "summaryNote",reviewed_sha AS "reviewedSha"`,
      [scopes, FEEDBACK_DAYS],
    );
    return rows[0] ?? null;
  }

  /** Whether nothing came in between since these reactions were claimed. */
  private async undisturbed({ id, claim }: FeedbackLook, db: Db): Promise<boolean> {
    const { rowCount } = await db.query(
      `SELECT 1 FROM reviews WHERE id=$1 AND coalesce(feedback_at::text,'')=$2
         AND status<>'running' FOR UPDATE`,
      [id, claim],
    );
    return !!rowCount;
  }

  /**
   * Saves what people made of the comments, unless a review changed them in the meantime. Gives the
   * findings of a merged request of which this does not tell what became of them.
   */
  async saveFeedback(
    look: FeedbackLook,
    { ended, headSha }: Pick<RequestFeedback, "ended" | "headSha">,
    summary: Pick<Rating, "good" | "bad">,
    threads: ThreadFeedback[],
  ): Promise<{ finalSha: string; findings: UnsettledFinding[] } | null> {
    const { id } = look;
    return transaction(this.pool, async (db) => {
      if (!(await this.undisturbed(look, db))) return null;
      const { rows } = await db.query<{ finalSha: string }>(
        `UPDATE reviews SET good=$2,bad=$3,ended=$4,
           final_sha=CASE WHEN $4::text IS NOT NULL THEN coalesce($5,head_sha) END
         WHERE id=$1 RETURNING coalesce(final_sha,head_sha) AS "finalSha"`,
        [id, summary.good, summary.bad, ended, headSha],
      );
      const { finalSha } = rows[0]!;
      await this.readThreads(id, threads, db);
      // A new answer can change what became of a finding.
      await db.query(
        `UPDATE findings f SET good=t.good,bad=t.bad,reactions=t.reactions,replies=t.replies,
           solved=CASE WHEN f.replies=t.replies THEN f.solved END,
           answer=CASE WHEN f.replies=t.replies THEN f.answer END,
           because=CASE WHEN f.replies=t.replies THEN f.because END
         FROM jsonb_to_recordset($2::jsonb)
           AS t(id text, good integer, bad integer, reactions jsonb, replies integer)
         WHERE f.review_id=$1 AND f.thread=t.id`,
        [id, JSON.stringify(threads)],
      );
      if (ended !== "merged") return { finalSha, findings: [] };
      // What a review settled is known. So is what nobody touched and nobody spoke about.
      const unsettled = `review_id=$1 AND thread IS NOT NULL AND solved IS NULL
        AND settled_by IS DISTINCT FROM 'review'`;
      await db.query(
        `UPDATE findings SET solved='no' WHERE ${unsettled} AND replies=0 AND seen_sha=$2`,
        [id, finalSha],
      );
      const { rows: findings } = await db.query<UnsettledFinding>(
        `SELECT ${FINDING},seen_sha IS NOT DISTINCT FROM $2 AS untouched FROM findings
         WHERE ${unsettled} ORDER BY created_at,position`,
        [id, finalSha],
      );
      return { finalSha, findings };
    });
  }

  /** What people wrote says more than a reaction, and the code more than either. */
  async outcome(id: string): Promise<RequestOutcome> {
    const { rows } = await this.pool.query<RequestOutcome>(
      `WITH posted AS (
         SELECT good,bad,CASE
           WHEN state='fixed' OR solved<>'no' THEN 'fixed'
           WHEN answer IN ('wrong','intended','minor') THEN 'rejected'
           WHEN state='dismissed' AND settled_by='review' THEN 'rejected'
           WHEN answer IN ('agreed','later') THEN 'agreed'
           WHEN bad>good THEN 'rejected' WHEN good>bad THEN 'agreed' END AS outcome
         FROM findings WHERE review_id=$1 AND thread IS NOT NULL)
       SELECT r.ended,p.findings,p.fixed,p.agreed,p.rejected,
         (r.good+p.good)::int AS good,(r.bad+p.bad)::int AS bad
       FROM reviews r,(SELECT count(*)::int AS findings,
         count(*) FILTER (WHERE outcome='fixed')::int AS fixed,
         count(*) FILTER (WHERE outcome='agreed')::int AS agreed,
         count(*) FILTER (WHERE outcome='rejected')::int AS rejected,
         coalesce(sum(good),0) AS good,coalesce(sum(bad),0) AS bad FROM posted) p
       WHERE r.id=$1`,
      [id],
    );
    return rows[0]!;
  }

  /** Saves what became of findings, unless something came in between. */
  async settle(look: FeedbackLook, settled: Settled[]): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      if (!(await this.undisturbed(look, db))) return false;
      await db.query(
        `UPDATE findings f SET solved=t.solved,answer=t.answer,because=t.because
         FROM jsonb_to_recordset($2::jsonb) AS t(id uuid, solved text, answer text, because text)
         WHERE f.review_id=$1 AND f.id=t.id`,
        [look.id, JSON.stringify(settled)],
      );
      return true;
    });
  }
}

import { randomUUID } from "node:crypto";
import type {
  ProjectSuggestion,
  ProjectSuggestions,
  RequestSuggestion,
  SuggestionSource,
} from "@af/core";
import type pg from "pg";

type Db = Pick<pg.ClientBase, "query">;

/** Opened by nobody for this long, a project's repositories are left alone until they return. */
const WATCHED_DAYS = 7;
/** A look that takes longer than this is given up, and another may start. */
const CLAIM_MINUTES = 10;

export interface RepositoryWatch {
  userId: string;
  repoId: string;
  claim: string;
}

/** What is known of a request from earlier looks. */
export interface WatchedRequest {
  number: number;
  fingerprint: string | null;
  seen: string[];
  /** Suggestions that are still on screen. */
  open: { id: string; signals: string[]; title: string }[];
}

/** What a look at one request found. */
export interface RequestFindings {
  number: number;
  title: string;
  url: string;
  provider: "github" | "gitlab";
  /** Null: something is still going on, so look again even if the list says the same. */
  fingerprint: string | null;
  /** Everything it may need now, judged or not. */
  signals: string[];
  /** The part of it that was judged, now or before. */
  seen: string[];
  suggestions: (RequestSuggestion & { sources: SuggestionSource[] })[];
}

export interface StoredSuggestion {
  id: string;
  repoId: string;
  number: number;
  url: string;
  provider: "github" | "gitlab";
  action: "fix" | "reply";
  title: string;
  reason: string;
  reply: string | null;
  signals: string[];
  /** Empty for those found before these were kept. */
  sources: SuggestionSource[];
  taskId: string | null;
}

const VISIBLE = "s.dismissed_at IS NULL AND s.task_id IS NULL";

/** Suggestions about people's own open requests, and when to look for them again. */
export class RequestSuggestions {
  constructor(private readonly pool: pg.Pool) {}

  private async tx<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }

  /**
   * Someone is looking at a project with these repositories: keep watching them for them.
   * True when one of them is due, and the watcher should not wait for its own time.
   */
  async view(userId: string, repoIds: string[]): Promise<boolean> {
    if (!repoIds.length) return false;
    const { rows } = await this.pool.query<{ due: boolean }>(
      `INSERT INTO repository_watches(user_id,repo_id) SELECT $1,unnest($2::uuid[])
       ON CONFLICT (user_id,repo_id) DO UPDATE SET viewed_at=now()
       RETURNING check_at<=now() AS due`,
      [userId, [...new Set(repoIds)].sort()],
    );
    return rows.some((row) => row.due);
  }

  async list(userId: string, repoIds: string[]): Promise<ProjectSuggestions> {
    const [{ rows: watches }, { rows }] = await Promise.all([
      this.pool.query<{ checked_at: Date | null; checking: boolean }>(
        `SELECT checked_at, claim IS NOT NULL OR check_at<=now() AS checking
         FROM repository_watches WHERE user_id=$1 AND repo_id=ANY($2::uuid[])`,
        [userId, repoIds],
      ),
      this.pool.query<
        Pick<ProjectSuggestion, "id" | "action" | "title" | "reason" | "tla" | "repo"> &
          ProjectSuggestion["request"] & { request_title: string; created_at: Date }
      >(
        `SELECT s.id,s.action,s.title,s.reason,s.created_at,t.key AS tla,r.name AS repo,
           w.provider,w.number,w.title AS request_title,w.url
         FROM request_suggestions s
         JOIN watched_requests w USING (user_id,repo_id,number)
         JOIN repos r ON r.id=s.repo_id JOIN tlas t ON t.id=r.tla_id
         WHERE s.user_id=$1 AND s.repo_id=ANY($2::uuid[]) AND ${VISIBLE}
         ORDER BY s.created_at DESC,s.number DESC,s.position`,
        [userId, repoIds],
      ),
    ]);
    const checked = watches.map((watch) => watch.checked_at);
    return {
      suggestions: rows.map((row) => ({
        id: row.id,
        action: row.action,
        title: row.title,
        reason: row.reason,
        tla: row.tla,
        repo: row.repo,
        request: {
          provider: row.provider,
          number: row.number,
          title: row.request_title,
          url: row.url,
        },
        createdAt: row.created_at.toISOString(),
      })),
      checking: watches.some((watch) => watch.checking),
      checkedAt:
        checked.length && checked.every((at) => at !== null)
          ? new Date(Math.min(...checked.map((at) => at.getTime()))).toISOString()
          : null,
    };
  }

  async find(userId: string, id: string): Promise<StoredSuggestion | null> {
    const { rows } = await this.pool.query<StoredSuggestion>(
      `SELECT s.id,s.repo_id AS "repoId",s.number,w.url,w.provider,s.action,s.title,s.reason,
         s.reply,s.signals,s.sources,s.task_id AS "taskId"
       FROM request_suggestions s JOIN watched_requests w USING (user_id,repo_id,number)
       WHERE s.user_id=$1 AND s.id=$2 AND s.dismissed_at IS NULL`,
      [userId, id],
    );
    return rows[0] ?? null;
  }

  async dismiss(userId: string, id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE request_suggestions SET dismissed_at=coalesce(dismissed_at,now())
       WHERE user_id=$1 AND id=$2`,
      [userId, id],
    );
    return !!rowCount;
  }

  /** The next repository to look at, held for the caller until it is done or takes too long. */
  async claim(): Promise<RepositoryWatch | null> {
    const claim = randomUUID();
    const { rows } = await this.pool.query<{ user_id: string; repo_id: string }>(
      `UPDATE repository_watches SET claim=$1, check_at=now()+make_interval(mins => $2)
       WHERE (user_id,repo_id) = (
         SELECT user_id,repo_id FROM repository_watches
         WHERE check_at<=now() AND viewed_at>now()-make_interval(days => $3)
         ORDER BY check_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING user_id,repo_id`,
      [claim, CLAIM_MINUTES, WATCHED_DAYS],
    );
    return rows[0] ? { userId: rows[0].user_id, repoId: rows[0].repo_id, claim } : null;
  }

  async known({ userId, repoId }: RepositoryWatch): Promise<WatchedRequest[]> {
    const { rows } = await this.pool.query<WatchedRequest>(
      `SELECT w.number,w.fingerprint,w.seen,coalesce((
         SELECT jsonb_agg(jsonb_build_object('id',s.id,'signals',s.signals,'title',s.title))
         FROM request_suggestions s WHERE (s.user_id,s.repo_id,s.number)=(w.user_id,w.repo_id,w.number)
           AND ${VISIBLE}),'[]') AS open
       FROM watched_requests w WHERE w.user_id=$1 AND w.repo_id=$2`,
      [userId, repoId],
    );
    return rows;
  }

  /** Whether the look still holds its repository. */
  private async holds(db: Db, { userId, repoId, claim }: RepositoryWatch) {
    const { rowCount } = await db.query(
      `SELECT 1 FROM repository_watches WHERE user_id=$1 AND repo_id=$2 AND claim=$3 FOR UPDATE`,
      [userId, repoId, claim],
    );
    return !!rowCount;
  }

  /**
   * Saves what one request showed. A suggestion goes once nothing it is about is left, so what
   * was settled on the host, or by pushing, disappears here without anyone saying so.
   */
  async save(watch: RepositoryWatch, found: RequestFindings): Promise<boolean> {
    const key = [watch.userId, watch.repoId, found.number];
    return this.tx(async (db) => {
      if (!(await this.holds(db, watch))) return false;
      const seen = found.seen.filter((signal) => found.signals.includes(signal));
      await db.query(
        `INSERT INTO watched_requests(user_id,repo_id,number,fingerprint,seen,title,url,provider)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (user_id,repo_id,number) DO UPDATE
         SET fingerprint=$4,seen=$5,title=$6,url=$7,provider=$8`,
        [...key, found.fingerprint, JSON.stringify(seen), found.title, found.url, found.provider],
      );
      await db.query(
        `DELETE FROM request_suggestions WHERE (user_id,repo_id,number)=($1,$2,$3)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(signals) signal WHERE signal=ANY($4::text[]))`,
        [...key, found.signals],
      );
      for (const [position, suggestion] of found.suggestions.entries()) {
        const { signals, action, title, reason, reply, sources } = suggestion;
        await db.query(
          `INSERT INTO request_suggestions(user_id,repo_id,number,position,signals,action,title,reason,reply,sources)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            ...[...key, position, JSON.stringify(signals), action, title, reason, reply ?? null],
            JSON.stringify(sources),
          ],
        );
      }
      return true;
    });
  }

  /**
   * Ends a look and sets the time of the next. `open` are the requests that are still open:
   * the others go, with what was suggested about them. Leave it out when they were not read.
   */
  async finish(watch: RepositoryWatch, minutes: number, open?: number[]): Promise<boolean> {
    return this.tx(async (db) => {
      if (!(await this.holds(db, watch))) return false;
      if (open)
        await db.query(
          "DELETE FROM watched_requests WHERE user_id=$1 AND repo_id=$2 AND NOT number=ANY($3::int[])",
          [watch.userId, watch.repoId, open],
        );
      await db.query(
        `UPDATE repository_watches SET claim=NULL, check_at=now()+make_interval(mins => $3),
           checked_at=CASE WHEN $4 THEN now() ELSE checked_at END
         WHERE user_id=$1 AND repo_id=$2`,
        [watch.userId, watch.repoId, minutes, open !== undefined],
      );
      return true;
    });
  }
}

/** Ties a suggestion to the chat that takes it on, in the transaction that creates the chat. */
export async function takeSuggestion(db: Db, userId: string, id: string, taskId: string) {
  const { rowCount } = await db.query(
    `UPDATE request_suggestions SET task_id=$3
     WHERE user_id=$1 AND id=$2 AND dismissed_at IS NULL AND task_id IS NULL`,
    [userId, id, taskId],
  );
  return !!rowCount;
}

import type pg from "pg";
import {
  type JiraBoard,
  type JiraChange,
  type JiraDemoStore,
  type JiraEvent,
  type JiraIssue,
  StoreError,
} from "@af/core";
import type { Db } from "./db";

const conflict = () =>
  new StoreError("conflict", "This issue changed. Refresh and review it before saving again.");

export class PgJiraDemo implements JiraDemoStore {
  constructor(private readonly pool: pg.Pool) {}

  async board(viewer: string): Promise<JiraBoard> {
    const people = await this.pool.query<JiraBoard["people"][number]>(
      `
      SELECT p.id,coalesce(u.display_name,p.sample_name) AS name,p.user_id IS NULL AS sample
      FROM jira_people p LEFT JOIN users u ON u.id=p.user_id
      ORDER BY p.id=$1 DESC, sample, name, p.id`,
      [viewer],
    );
    const issues = await this.pool.query<JiraIssue>(`
      SELECT id,label,summary,description,assignee,reporter,status,kind,priority,revision
      FROM jira_issues ORDER BY rank,id`);
    const comments = await this.pool.query<JiraBoard["comments"][number]>(
      `
      SELECT c.id,c.issue_id AS "issueId",c.body,c.author,c.reply_to IS NOT NULL AS bot,
        to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        CASE WHEN t.id IS NOT NULL THEN json_build_object('id',t.id,'status',t.status,
          'mr',(SELECT p.receipt#>>'{link,url}' FROM private_publications p
                 WHERE p.task_id=t.id AND p.receipt->>'phase'='published'
                 ORDER BY p.seq DESC LIMIT 1)) END AS task
      FROM jira_comments c LEFT JOIN tasks t ON t.id=c.task_id AND t.requester_id=$1
      ORDER BY c.created_at,c.id`,
      [viewer],
    );
    return { people: people.rows, issues: issues.rows, comments: comments.rows };
  }

  async change(user: string, change: JiraChange) {
    if (change.action === "comment") {
      // A repeated POST (including after an interrupted response) delivers the same event.
      const { rows } = await this.pool.query<{
        id: string;
        issue_id: number;
        body: string;
        revision: number;
      }>(
        `
        INSERT INTO jira_comments(issue_id,revision,author,body,nonce)
        SELECT id,$2,$3,$4,$5 FROM jira_issues WHERE id=$1
        ON CONFLICT (author,nonce) DO UPDATE SET nonce=excluded.nonce
        RETURNING id,issue_id,body,revision`,
        [change.id, change.revision, user, change.body, change.nonce],
      );
      const comment = rows[0];
      if (!comment) throw new StoreError("not_found", "Issue not found.");
      if (
        comment.issue_id !== change.id ||
        comment.body !== change.body ||
        comment.revision !== change.revision
      )
        throw conflict();
      return { id: change.id, commentId: comment.id };
    }
    const f = change.fields;
    if (
      f.assignee &&
      !(await this.pool.query("SELECT 1 FROM jira_people WHERE id=$1", [f.assignee])).rowCount
    )
      throw new StoreError("invalid", "Unknown assignee.");
    const fields = [f.summary, f.description, f.kind, f.priority, f.status, f.assignee];
    if (change.action === "create") {
      const { rows } = await this.pool.query<{ id: number }>(
        `
        INSERT INTO jira_issues(summary,description,kind,priority,status,assignee,reporter,rank,label)
        VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT coalesce(max(rank),0)+1 FROM jira_issues),$8) RETURNING id`,
        [...fields, user, f.label],
      );
      return rows[0]!;
    }
    const { rowCount } = await this.pool.query(
      `
      UPDATE jira_issues SET label=coalesce($11,label),summary=coalesce($1,summary),description=coalesce($2,description),
        kind=coalesce($3,kind),priority=coalesce($4,priority),status=coalesce($5,status),
        assignee=CASE WHEN $7 THEN $6 ELSE assignee END, revision=revision+1,
        rank=CASE WHEN $5::text IS NULL THEN rank WHEN $10::integer IS NULL THEN (SELECT max(rank)+1 FROM jira_issues)
          ELSE (SELECT (b.rank+coalesce((SELECT max(a.rank) FROM jira_issues a WHERE a.status=$5 AND a.rank<b.rank),b.rank-2))/2
            FROM jira_issues b WHERE b.id=$10 AND b.status=$5) END
      WHERE id=$8 AND revision=$9 AND ($10::integer IS NULL OR EXISTS(SELECT 1 FROM jira_issues WHERE id=$10 AND status=$5))`,
      [...fields, "assignee" in f, change.id, change.revision, change.before, f.label],
    );
    if (!rowCount) throw conflict();
    return { id: change.id };
  }

  async readComment(id: string): Promise<JiraEvent | null> {
    const { rows } = await this.pool.query<JiraEvent>(
      `
      SELECT to_jsonb(i)-'rank' AS issue,c.author,c.body,c.revision
      FROM jira_comments c JOIN jira_issues i ON i.id=c.issue_id
      WHERE c.id=$1 AND c.author IS NOT NULL AND c.reply_to IS NULL
        AND NOT EXISTS(SELECT 1 FROM jira_comments WHERE reply_to=c.id)`,
      [id],
    );
    return rows[0] ?? null;
  }

  async reply(id: string, body: string) {
    await this.pool.query(
      `
      INSERT INTO jira_comments(issue_id,revision,reply_to,body)
      SELECT issue_id,revision,id,$2 FROM jira_comments WHERE id=$1
      ON CONFLICT (reply_to) DO NOTHING`,
      [id, body],
    );
  }
}

/** Same transaction as the queue insert. Losing a race rolls back the entire start. */
export async function acknowledgeJira(db: Db, comment: string, user: string, task: string) {
  const result = await db.query(
    `
    WITH current_issue AS (
      SELECT i.id,i.revision FROM jira_issues i JOIN jira_comments c ON c.issue_id=i.id
      WHERE c.id=$1 AND i.assignee=$2 AND c.author=$2 AND i.revision=c.revision FOR UPDATE OF i
    )
    INSERT INTO jira_comments(issue_id,revision,reply_to,body,task_id)
    SELECT id,revision,$1,'I queued a Codi Box for this ticket.',$3 FROM current_issue
    ON CONFLICT (reply_to) DO NOTHING`,
    [comment, user, task],
  );
  if (!result.rowCount) throw conflict();
}

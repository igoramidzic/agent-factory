import type pg from "pg";
import {
  StoreError,
  type ChatFeedback,
  type Feedback,
  type FoundFeedback,
  type SaveFeedback,
  type SearchFeedback,
} from "@af/core";

const PAGE = 20;

/** What people thought of responses and chats. Callers check that a chat is the person's own. */
export class FeedbackOnChats {
  constructor(private readonly pool: pg.Pool) {}

  async read(taskId: string): Promise<ChatFeedback> {
    const { rows } = await this.pool.query<Omit<Feedback, "seq"> & { seq: string }>(
      "SELECT seq, rating, reasons, details FROM chat_feedback WHERE task_id=$1 ORDER BY seq",
      [taskId],
    );
    return { feedback: rows.map((row) => ({ ...row, seq: Number(row.seq) || null })) };
  }

  /** What a person said about their own chats, newest first. */
  async search(userId: string, { text, page }: SearchFeedback): Promise<FoundFeedback> {
    const where = text ? `WHERE f.details ILIKE '%${text}%'` : "";
    const { rows } = await this.pool.query<
      Omit<Feedback, "seq"> & { seq: string; taskId: string; at: Date }
    >(
      `SELECT f.task_id AS "taskId", f.seq, f.rating, f.reasons, f.details, f.updated_at AS at
       FROM chat_feedback f JOIN tasks t ON t.id=f.task_id ${where}
       ORDER BY f.updated_at DESC LIMIT $1 OFFSET $2`,
      [PAGE, page * PAGE],
    );
    const { rows: counts } = await this.pool.query<{ good: number; total: number }>(
      `SELECT count(*) FILTER (WHERE f.rating='good')::int AS good, count(*)::int AS total
       FROM chat_feedback f JOIN tasks t ON t.id=f.task_id
       WHERE t.requester_id=$1`,
      [userId],
    );
    const { good, total } = counts[0]!;
    return {
      results: rows.map((row) => ({
        ...row,
        seq: Number(row.seq) || null,
        at: row.at.toISOString(),
      })),
      goodPercent: Math.round((good / total) * 100),
      more: rows.length === PAGE,
    };
  }

  async save(taskId: string, { seq, rating, reasons, details }: SaveFeedback): Promise<void> {
    if (!rating) {
      await this.pool.query("DELETE FROM chat_feedback WHERE task_id=$1 AND seq=$2", [
        taskId,
        seq ?? 0,
      ]);
      return;
    }
    const { rowCount } = await this.pool.query(
      `INSERT INTO chat_feedback (task_id, seq, rating, reasons, details)
       SELECT $1, $2, $3, $4, $5
       -- A stopped response ends with the last thing the agent said.
       WHERE $2::bigint=0 OR EXISTS (SELECT 1 FROM task_events
         WHERE task_id=$1 AND seq=$2 AND type IN ('task.completed','agent.message'))
       ON CONFLICT (task_id, seq) DO UPDATE
         SET rating=excluded.rating, reasons=excluded.reasons, details=excluded.details,
             updated_at=now()`,
      [taskId, seq ?? 0, rating, reasons, details],
    );
    if (!rowCount) throw new StoreError("not_found", "This response is not in the chat.");
  }
}

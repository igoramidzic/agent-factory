import type pg from "pg";
import { StoreError, type ChatFeedback, type Feedback, type SaveFeedback } from "@af/core";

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

  /** The turn that gave a response. Null: it is not in the chat. */
  async turnOf(taskId: string, seq: number): Promise<number | null> {
    const { rows } = await this.pool.query<{ messageId: string | null }>(
      `SELECT payload->>'messageId' AS "messageId" FROM task_events WHERE task_id=$1 AND seq=$2`,
      [taskId, seq],
    );
    return Number(/^answer-(\d+)$/.exec(rows[0]?.messageId ?? "")?.[1]) || null;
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

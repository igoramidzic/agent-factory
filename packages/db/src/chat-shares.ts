import { randomBytes } from "node:crypto";
import type pg from "pg";
import {
  type ChatShare,
  planMarkdown,
  planSchema,
  type SharedChat,
  type SharedMessage,
  StoreError,
} from "@af/core";

const ENDED = "('task.completed','task.failed','task.cancelled')";

/** Read-only copies of chats. Callers check that a chat is the person's own before sharing it. */
export class ChatShares {
  constructor(private readonly pool: pg.Pool) {}

  async state(taskId: string): Promise<ChatShare> {
    const { rows } = await this.pool.query<{
      title: string;
      through: string | null;
      token: string | null;
      shared_title: string;
      shared_through: string;
      updated_at: Date;
    }>(
      `SELECT t.title, s.token, s.title AS shared_title, s.through_seq AS shared_through, s.updated_at,
         (SELECT max(seq) FROM task_events WHERE task_id=t.id AND type IN ${ENDED}) AS through
       FROM tasks t LEFT JOIN chat_shares s ON s.task_id=t.id WHERE t.id=$1`,
      [taskId],
    );
    const row = rows[0];
    if (!row) throw new StoreError("not_found", `task ${taskId} not found`);
    const through = Number(row.through);
    const messages = through ? await this.messages(taskId, through) : [];
    return {
      share: row.token
        ? {
            token: row.token,
            sharedAt: row.updated_at.toISOString(),
            // A turn that adds nothing to show is no reason to update.
            outdated:
              row.title !== row.shared_title ||
              (messages.at(-1)?.seq ?? 0) > Number(row.shared_through),
          }
        : null,
      preview: messages.length ? { through, title: row.title, messages } : null,
    };
  }

  /** Shares through the end of a turn. Sharing again keeps the link and moves it on. */
  async share(taskId: string, through: number): Promise<void> {
    const { rowCount } = await this.pool.query(
      `INSERT INTO chat_shares (token, task_id, title, through_seq)
       SELECT $3, t.id, t.title, e.seq FROM tasks t
       JOIN task_events e ON e.task_id=t.id AND e.seq=$2 AND e.type IN ${ENDED}
       WHERE t.id=$1
       ON CONFLICT (task_id) DO UPDATE
         SET title=excluded.title, through_seq=excluded.through_seq, updated_at=now()`,
      [taskId, through, randomBytes(24).toString("base64url")],
    );
    if (!rowCount) throw new StoreError("conflict", "The chat changed. Try sharing it again.");
  }

  async stop(taskId: string): Promise<void> {
    await this.pool.query("DELETE FROM chat_shares WHERE task_id=$1", [taskId]);
  }

  async read(token: string, viewerId: string): Promise<SharedChat | null> {
    const { rows } = await this.pool.query<{
      task_id: string;
      title: string;
      through_seq: string;
      updated_at: Date;
      requester_id: string;
      display_name: string;
    }>(
      `SELECT s.*, t.requester_id, u.display_name FROM chat_shares s
       JOIN tasks t ON t.id=s.task_id JOIN users u ON u.id=t.requester_id WHERE s.token=$1`,
      [token],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      title: row.title,
      sharedBy: row.display_name,
      sharedAt: row.updated_at.toISOString(),
      ...(row.requester_id === viewerId && { chatId: row.task_id }),
      messages: await this.messages(row.task_id, Number(row.through_seq)),
    };
  }

  /**
   * What was asked and what was answered. This names every field that leaves the chat:
   * a new kind of event, or a new field on one, stays private until it is added here.
   */
  private async messages(taskId: string, through: number): Promise<SharedMessage[]> {
    const { rows } = await this.pool.query<{
      seq: string;
      created_at: Date;
      type: string;
      text: string | null;
      files: number | null;
      plan: unknown;
    }>(
      `SELECT e.seq, e.created_at, e.type,
         CASE e.type WHEN 'task.created' THEN t.prompt
                     WHEN 'user.message' THEN e.payload->>'text'
                     WHEN 'task.completed' THEN e.payload->>'summary' END AS text,
         (e.payload->>'fileCount')::int AS files,
         CASE e.type WHEN 'task.completed' THEN e.payload->'plan' END AS plan
       FROM task_events e JOIN tasks t ON t.id=e.task_id
       WHERE e.task_id=$1 AND e.seq<=$2
         AND e.type IN ('task.created','user.message','task.completed','task.failed','task.cancelled')
         -- Sub-agents and automations write messages too. Those are not the person's words.
         AND NOT (e.type='user.message'
           AND (e.payload ? 'from' OR e.payload->>'source' IS NOT DISTINCT FROM 'automatic'))
         AND NOT (e.type='task.created' AND t.options->>'startSource' IS NOT DISTINCT FROM 'automatic')
         -- Reviews are read with the reader's own access to the merge request.
         AND NOT (e.type='task.completed' AND EXISTS (
           SELECT 1 FROM private_reviews r
           WHERE r.task_id=e.task_id AND r.turn=(e.payload->>'turn')::int))
       ORDER BY e.seq`,
      [taskId, through],
    );
    const messages: SharedMessage[] = [];
    for (const row of rows) {
      const base = { seq: Number(row.seq), at: row.created_at.toISOString() };
      const text = row.text?.trim();
      if (row.type === "task.failed" || row.type === "task.cancelled") {
        // Only a question left without an answer needs explaining.
        if (messages.at(-1)?.role === "requester") messages.push({ ...base, role: "stopped" });
      } else if (row.type === "task.completed") {
        const plan = planSchema.safeParse(row.plan).data;
        const said = [text, plan && planMarkdown(plan)].filter(Boolean).join("\n\n");
        if (said) messages.push({ ...base, role: "assistant", text: said });
      } else if (text || row.files)
        messages.push({
          ...base,
          role: "requester",
          text: text ?? "",
          ...(row.files && { files: row.files }),
        });
    }
    return messages;
  }
}

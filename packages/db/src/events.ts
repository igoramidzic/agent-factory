import { type ChatAttachment, StoreError, type TaskEvent, type TaskEventType } from "@af/core";
import { type Db, pgCode } from "./db";
import { type EventRow, mapEvent } from "./rows";

/**
 * Adds to a chat's history. The notification is part of the inserting statement, so it is
 * delivered at commit.
 */
export async function insertEvent(
  db: Db,
  taskId: string,
  type: TaskEventType,
  payload: Record<string, unknown>,
): Promise<TaskEvent> {
  try {
    const { rows } = await db.query<EventRow>(
      `WITH e AS (
         INSERT INTO task_events (task_id, type, payload) VALUES ($1, $2, $3) RETURNING *
       )
       SELECT e.*, pg_notify('af_events', json_build_object('taskId', e.task_id, 'seq', e.seq)::text)
       FROM e`,
      [taskId, type, JSON.stringify(payload)],
    );
    return mapEvent(rows[0]!);
  } catch (error) {
    if (pgCode(error) === "23503") throw new StoreError("not_found", `task ${taskId} not found`);
    throw error;
  }
}

/** A message with its files, which are kept apart from the history that clients replay. */
export async function insertMessageEvent(
  db: Db,
  taskId: string,
  type: "task.created" | "user.message",
  payload: Record<string, unknown>,
  attachment?: ChatAttachment,
) {
  const files = attachment?.kind === "files" ? attachment.files : undefined;
  const event = await insertEvent(db, taskId, type, {
    ...payload,
    attachment: attachment?.kind,
    fileCount: files?.length,
  });
  if (files)
    await db.query("INSERT INTO chat_files (message_seq, files) VALUES ($1, $2)", [
      event.seq,
      JSON.stringify(files),
    ]);
}

export async function notifyQueued(db: Db): Promise<void> {
  await db.query("SELECT pg_notify('af_queue', '')");
}

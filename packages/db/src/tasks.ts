import { StoreError, type Task, TERMINAL_STATUSES } from "@af/core";
import type { Db } from "./db";
import type { TaskRow } from "./rows";

// What every change to a chat goes through: which rows it concerns, and who may change them.

// Tasks from before chats have no workflow. They are kept to be read and nothing claims them.
export const SERVICE = "options->>'workflow' = 'conversation'";
/** A chat whose next step is the model's. */
export const INFERENCE = `(${SERVICE} AND execution_id IS NULL AND publication_id IS NULL)`;
/** A command, an edit or a publication a chat queued. The service runs these itself. */
export const CHAT_WORK = "(execution_id IS NOT NULL OR publication_id IS NOT NULL)";
export const ACTIVE_TASK = "status IN ('queued', 'running')";

export const isTerminal = (status: Task["status"]) => TERMINAL_STATUSES.includes(status);

export async function lockTask(db: Db, taskId: string): Promise<TaskRow> {
  const { rows } = await db.query<TaskRow>("SELECT * FROM tasks WHERE id = $1 FOR UPDATE", [
    taskId,
  ]);
  if (!rows[0]) throw new StoreError("not_found", `task ${taskId} not found`);
  return rows[0];
}

/** Locks a chat for the turn that works on it. Undefined once the turn no longer holds it. */
export async function held(db: Db, taskId: string, worker: string): Promise<TaskRow | undefined> {
  const { rows } = await db.query<TaskRow>(
    `SELECT * FROM tasks WHERE id=$1 AND ${INFERENCE} AND status='running'
     AND locked_by=$2 AND lease_expires_at > clock_timestamp() FOR UPDATE`,
    [taskId, worker],
  );
  return rows[0];
}

/** The same, and undefined as well once its requester stopped the turn. */
export async function working(db: Db, taskId: string, worker: string) {
  const task = await held(db, taskId, worker);
  return task?.cancel_requested ? undefined : task;
}

/**
 * Refuses a change while a publication of this chat is under way or unresolved. `steering`: the
 * change is a message for a turn at work, which still reads it after its own push.
 */
export async function unlocked(db: Db, task: TaskRow, steering = false) {
  if (task.options.workflow !== "conversation") return;
  if (steering && task.publication_id) {
    const { rowCount } = await db.query(
      "SELECT 1 FROM private_publications WHERE id=$1 AND resumes IS NOT NULL AND previous_status='queued'",
      [task.publication_id],
    );
    if (rowCount) return;
  }
  // One of any repository holds the whole chat, so its work can't move away underneath it.
  if (
    task.publication_id ||
    (
      await db.query(
        "SELECT 1 FROM private_publications WHERE task_id=$1 AND reservation IS NOT NULL",
        [task.id],
      )
    ).rowCount
  )
    throw new StoreError("conflict", "Stop or resolve publication before changing this chat.");
}

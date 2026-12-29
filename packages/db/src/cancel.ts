import type pg from "pg";
import { initialState, type Task } from "@af/core";
import { type Db, transaction } from "./db";
import { interruptedDraft } from "./drafts";
import { insertEvent } from "./events";
import { closeExecution, failedExecution, queuedExecution } from "./executions";
import { Publications } from "./publications";
import { mapTask, type TaskRow, toJson } from "./rows";
import { leaveReport } from "./subagents";
import { isTerminal, lockTask, SERVICE } from "./tasks";
import { keepUnfinished } from "./transcripts";

/**
 * A queued or waiting chat is cancelled on the spot. A running one gets `cancel_requested`, which
 * wakes whoever holds it. A stopped one is unchanged.
 */
export async function requestCancel(pool: pg.Pool, taskId: string): Promise<Task> {
  return transaction(pool, async (db) => {
    const task = await lockTask(db, taskId);
    if (task.publication_id) {
      await new Publications(db, task).interrupted();
      const left = await lockTask(db, taskId);
      // A turn that pushed in the middle of its work would go on now. It was stopped too.
      return left.status === "queued" ? cancelTask(db, taskId) : mapTask(left);
    }
    if (isTerminal(task.status)) return mapTask(task);

    if (task.status === "running") {
      const { rows } = await db.query<TaskRow>(
        "UPDATE tasks SET cancel_requested = true, updated_at = now() WHERE id = $1 RETURNING *",
        [taskId],
      );
      await db.query("SELECT pg_notify('af_cancel', $1)", [taskId]);
      if (!task.cancel_requested) {
        await insertEvent(db, taskId, "task.log", { message: "Cancellation requested" });
      }
      return mapTask(rows[0]!);
    }

    return cancelTask(db, taskId);
  });
}

/** Ends a chat's turn where it stands. What it was asked stays in its memory, unanswered. */
export async function cancelTask(
  db: Db,
  taskId: string,
  reason = "cancelled by request",
): Promise<Task> {
  const task = await lockTask(db, taskId);
  await keepUnfinished(db, task, "The user stopped it. Do not continue it unless they ask.");
  await leaveReport(
    db,
    task,
    "cancelled",
    "This sub-agent was stopped before it finished. It left no result for this turn.",
  );
  const pending = await queuedExecution(db, task);
  if (pending) await closeExecution(db, pending, failedExecution("cancelled"), true);
  const { rows } = await db.query<TaskRow>(
    `UPDATE tasks SET status = 'cancelled', execution_id=NULL,
      state=CASE WHEN ${SERVICE} THEN jsonb_set(CASE WHEN state IS NULL OR state='{}' THEN $2::jsonb ELSE state - 'attachment' - 'publicationRevision' - 'reviewFix' END,'{lastMessageSeq}',
       to_jsonb(coalesce((SELECT max(seq) FROM task_events WHERE task_id=$1 AND type='user.message'),0))) ELSE state END,
      cancel_requested = false, finished_at = now(), updated_at = now(),
                        locked_by = NULL, lease_expires_at = NULL
       WHERE id = $1 RETURNING *`,
    [taskId, toJson(initialState())],
  );
  await interruptedDraft(db, rows[0]!);
  await insertEvent(db, taskId, "task.cancelled", { reason });
  return mapTask(rows[0]!);
}

import type pg from "pg";
import { type Heartbeat, parseState, StoreError } from "@af/core";
import { cancelTask } from "./cancel";
import { type Db, transaction } from "./db";
import { interruptedDraft } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { closeExecution, failedExecution, queuedExecution } from "./executions";
import type { ChannelListener } from "./listener";
import { Publications } from "./publications";
import { reviewTurn } from "./reviews";
import { executionIdentity, type ExecutionRow, mapTask, type TaskRow } from "./rows";
import { leaveReport } from "./subagents";
import { CHAT_WORK, INFERENCE, SERVICE } from "./tasks";
import { keepUnfinished } from "./transcripts";

// Who works on a queued chat, for how long, and what happens when that process is gone.

/** Takes the oldest queued task that fits, past any that is being written to at the moment. */
export async function claimNext(
  db: Db,
  fits: string,
  holder: string,
  leaseMs: number,
  values: unknown[] = [],
) {
  const { rows } = await db.query<TaskRow & { queue_ms: number }>(
    `UPDATE tasks SET status = 'running', locked_by = $1,
                      lease_expires_at = now() + $2::double precision * interval '1 millisecond',
                      started_at = COALESCE(started_at, now()), updated_at = now()
     FROM (
       -- NO KEY UPDATE, not UPDATE: an event being written that refers to the task
       -- holds a KEY SHARE lock on it, which FOR UPDATE would count as taken and skip.
       SELECT id AS candidate, queued_at AS submitted FROM tasks
       WHERE status = 'queued' AND NOT cancel_requested AND ${fits}
       ORDER BY queued_at, id
       FOR NO KEY UPDATE SKIP LOCKED
       LIMIT 1
     ) pending WHERE tasks.id = pending.candidate
     RETURNING tasks.*, greatest(0, extract(epoch from now()-pending.submitted)*1000)::float8 AS queue_ms`,
    [holder, leaseMs, ...values],
  );
  return rows[0];
}

/** The next chat turn, while fewer than `limit` of them run. */
export async function claimConversation(
  pool: pg.Pool,
  workerId: string,
  leaseMs: number,
  limit: number,
) {
  return transaction(pool, async (db) => {
    // Across replicas, serialize only service slot allocation, never inference.
    await db.query("SELECT pg_advisory_xact_lock(726242, hashtext(current_schema()))");
    const active = await db.query<{ full: boolean }>(
      `SELECT count(*) >= $1 AS full FROM tasks WHERE status='running' AND ${INFERENCE}`,
      [limit],
    );
    if (active.rows[0]!.full) return null;
    const task = await claimNext(db, INFERENCE, workerId, leaseMs);
    if (!task) return null;
    const { turn } = parseState(task.state);
    const latest = await db.query<ExecutionRow>(
      "SELECT * FROM conversation_executions WHERE task_id=$1 AND turn=$2 ORDER BY created_at DESC LIMIT 1",
      [task.id, turn],
    );
    if (latest.rows[0])
      await insertEvent(db, task.id, "execution", {
        ...executionIdentity(latest.rows[0]),
        phase: "continuing",
      });
    await insertEvent(db, task.id, "task.status", {
      status: "running",
      messageId: "answer-" + turn,
    });
    return {
      ...mapTask(task),
      queueMs: Math.round(task.queue_ms),
      privateReview: await reviewTurn(db, task),
      ...(task.analyst_session_id && { analystConnected: true }),
    };
  });
}

/**
 * Whether a chat turn could be claimed now. True right after a claim found nothing:
 * the turn's row was being written at that instant and the claim skipped it.
 */
export async function conversationWaiting(db: Db, limit: number): Promise<boolean> {
  const { rows } = await db.query<{ waiting: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM tasks WHERE status='queued' AND NOT cancel_requested AND ${INFERENCE})
        AND (SELECT count(*) FROM tasks WHERE status='running' AND ${INFERENCE}) < $1 AS waiting`,
    [limit],
  );
  return rows[0]!.waiting;
}

export async function heartbeat(
  db: Db,
  taskId: string,
  workerId: string,
  leaseMs: number,
): Promise<Heartbeat> {
  const { rows } = await db.query<{ cancel_requested: boolean }>(
    `UPDATE tasks SET lease_expires_at = now() + $3::double precision * interval '1 millisecond'
     WHERE id = $1 AND locked_by = $2 AND status = 'running'
       AND lease_expires_at > now()
     RETURNING cancel_requested`,
    [taskId, workerId, leaseMs],
  );
  if (rows[0]) return { owned: true, cancelRequested: rows[0].cancel_requested };
  const lost = await db.query<{ cancel_requested: boolean }>(
    "SELECT cancel_requested FROM tasks WHERE id = $1",
    [taskId],
  );
  return { owned: false, cancelRequested: lost.rows[0]?.cancel_requested ?? false };
}

/** Waits for cancellation of this lease. False when the caller stops waiting. */
export async function waitForCancel(
  db: Db,
  listener: ChannelListener,
  taskId: string,
  workerId: string,
  signal: AbortSignal,
): Promise<boolean> {
  // Listen before reading. A notification alone could belong to an earlier turn or
  // another schema in this database.
  let wake!: () => void;
  const notice = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const unsubscribe = await listener.subscribe("af_cancel", (id) => {
    if (id === taskId) wake();
  });
  signal.addEventListener("abort", wake);
  try {
    const requested = async () => {
      const { rows } = await db.query<{ cancel_requested: boolean }>(
        `SELECT cancel_requested FROM tasks
         WHERE id = $1 AND locked_by = $2 AND status = 'running' AND lease_expires_at > now()`,
        [taskId, workerId],
      );
      if (!rows[0]) throw new StoreError("conflict", "This process no longer holds the chat.");
      return rows[0].cancel_requested;
    };
    if (signal.aborted) return false;
    if (await requested()) return true;
    await notice;
    return !signal.aborted && (await requested());
  } finally {
    signal.removeEventListener("abort", wake);
    unsubscribe();
  }
}

/** Gives back the chats whose process stopped, and gives up on those it stopped for too often. */
export async function recoverConversations(pool: pg.Pool, maxAttempts: number): Promise<number> {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<TaskRow>(
      // A running task with no lease at all has no process either: treat it the same.
      `SELECT * FROM tasks
       WHERE (status = 'running' AND ${SERVICE} AND (lease_expires_at IS NULL OR lease_expires_at < now()))
       OR (${CHAT_WORK} AND status='queued' AND queued_at < now()-interval '30 minutes')
       ORDER BY created_at FOR UPDATE SKIP LOCKED`,
    );
    let requeued = false;
    for (const task of rows) {
      const attempts = task.attempts + 1;
      if (task.publication_id) {
        await new Publications(db, task).interrupted();
      } else if (task.cancel_requested) {
        await cancelTask(db, task.id, "cancelled after the service stopped");
      } else if (task.execution_id) {
        const execution = (await queuedExecution(db, task))!;
        await closeExecution(
          db,
          execution,
          failedExecution(
            execution.phase === "running"
              ? "uncertain"
              : execution.phase === "queued"
                ? "expired"
                : "infrastructure",
          ),
        );
      } else if (attempts > maxAttempts) {
        const error = `The service stopped ${attempts} times while this chat was working.`;
        await db.query(
          `UPDATE tasks SET status = 'failed', error = $2, attempts = $3, finished_at = now(),
                            state=CASE WHEN ${SERVICE} THEN jsonb_set(coalesce(state,'{}'::jsonb) - 'attachment' - 'publicationRevision' - 'reviewFix','{lastMessageSeq}',
                             to_jsonb(coalesce((SELECT max(seq) FROM task_events WHERE task_id=$1 AND type='user.message'),0))) ELSE state END,
                            updated_at = now(), locked_by = NULL, lease_expires_at = NULL
           WHERE id = $1`,
          [task.id, error, attempts],
        );
        await keepUnfinished(db, task, "The service stopped several times while working.");
        await interruptedDraft(db, task.id);
        await insertEvent(db, task.id, "task.failed", { error });
        await leaveReport(db, task, "failed", error);
      } else {
        await db.query(
          `UPDATE tasks SET status = 'queued', attempts = $2, updated_at = now(),
                            locked_by = NULL, lease_expires_at = NULL
           WHERE id = $1`,
          [task.id, attempts],
        );
        await insertEvent(db, task.id, "task.log", {
          message: `The service stopped. Starting again (attempt ${attempts} of ${maxAttempts}).`,
        });
        requeued = true;
      }
    }
    if (requeued) await notifyQueued(db);
    return rows.length;
  });
}

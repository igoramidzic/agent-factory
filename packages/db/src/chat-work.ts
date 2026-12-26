import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  type BoxLimits,
  type ExecutionUpdate,
  executionUpdateSchema,
  type PublicationUpdate,
  type Repo,
  sanitizeExecutionText,
  type WorkClaim,
} from "@af/core";
import { cancelTask } from "./cancel";
import { type Db, transaction } from "./db";
import { draftEvent, saveCheckpoint, versions } from "./drafts";
import { insertEvent } from "./events";
import { closeExecution, executionRepo, failedExecution } from "./executions";
import { claimNext } from "./leases";
import { Publications } from "./publications";
import { findTla } from "./repositories";
import { executionIdentity, type ExecutionRow } from "./rows";
import { CHAT_WORK, lockTask } from "./tasks";

// The commands, edits and publications that chats queue, as the service runs them.

/** The next command, edit or publication that a chat queued. */
export async function claimWork(
  pool: pg.Pool,
  workerId: string,
  leaseMs: number,
  limits: BoxLimits,
): Promise<WorkClaim | null> {
  return transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(726241, hashtext(current_schema()))");
    const lease = randomUUID();
    const task = await claimNext(
      db,
      `${CHAT_WORK}
       AND (SELECT count(*) FROM tasks b WHERE b.status='running' AND ${CHAT_WORK})<$3
       AND (SELECT count(*) FROM tasks b WHERE b.requester_id=tasks.requester_id AND b.status='running' AND ${CHAT_WORK})<$4
       ${
         limits.commands === false
           ? `AND (execution_id IS NULL OR EXISTS (SELECT 1 FROM conversation_executions c
                WHERE c.id=tasks.execution_id AND c.checkpoint?'edit'))`
           : ""
       }`,
      "conversation:box:" + lease,
      leaseMs,
      [limits.max, limits.perUser],
    );
    if (!task) return null;
    if (task.publication_id) {
      const publication = await new Publications(db, task).claim(workerId, lease);
      return publication ? { id: task.id, publication } : null;
    }
    const result = await db.query<ExecutionRow>(
      "UPDATE conversation_executions SET phase='provisioning',claimed_at=now(),worker_id=$2,lease=$3 WHERE id=$1 AND phase='queued' RETURNING *",
      [task.execution_id, workerId, lease],
    );
    const row = result.rows[0]!;
    const repo = await executionRepo(db, row);
    if (!repo) {
      await closeExecution(db, row, failedExecution("access"));
      return null;
    }
    const { active } = await versions(db, task, row.turn);
    if (active?.id !== row.checkpoint.draftRevision || active?.digest !== row.checkpoint.digest) {
      await closeExecution(db, row, failedExecution("restore"));
      return null;
    }
    await insertEvent(db, task.id, "execution", {
      ...executionIdentity(row),
      phase: "provisioning",
      queueMs: Math.round(task.queue_ms),
    });
    repo.sandboxImage ??= (await findTla(db, repo.tlaId))?.settings.sandboxImage;
    return {
      id: task.id,
      execution: {
        ...(task.environment && { environment: task.environment }),
        id: row.id,
        taskId: task.id,
        requesterId: row.requester_id,
        repo,
        lease,
        revision: row.revision,
        operation: row.operation,
        ...(row.checkpoint.baseline
          ? { baseline: true }
          : {
              draft: active && { id: active.id, digest: active.digest, files: active.files },
              digest: row.checkpoint.digest,
              draftRevision: row.checkpoint.draftRevision,
            }),
        // A draft is saved against the branch head it was made on, as for an edit.
        ...(!row.checkpoint.baseline &&
          !row.checkpoint.edit &&
          !repo.readOnly &&
          row.checkpoint.headSha === row.revision.sha && { capture: true as const }),
        proposal: row.checkpoint.proposal,
        edit: row.checkpoint.edit,
        toolCallId: row.tool_call_id,
      },
    };
  });
}

/** What the process that runs a command or an edit reports. `lost`: it is no longer its to run. */
export async function executionUpdate(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  lease: string,
  change: ExecutionUpdate,
): Promise<"ok" | "lost" | "cancelled" | "access"> {
  const update = executionUpdateSchema.parse(change);
  return transaction(pool, async (db) => {
    const { rows } = await db.query<ExecutionRow & { cancel_requested: boolean }>(
      `SELECT e.*,t.cancel_requested FROM tasks t JOIN conversation_executions e ON t.execution_id=e.id
       WHERE t.id=$1 AND e.worker_id=$2 AND e.lease=$3 AND t.status='running' AND
       t.locked_by='conversation:box:'||e.lease::text AND t.lease_expires_at>clock_timestamp() FOR UPDATE OF t`,
      [taskId, worker, lease],
    );
    const row = rows[0];
    if (!row) return "lost";
    if (row.cancel_requested) {
      if (update.phase === "finish") await cancelTask(db, taskId);
      return "cancelled";
    }
    const repo = await executionRepo(db, row);
    if (update.phase === "finish") return finishExecution(db, row, repo, update);
    if (!repo) return "access";
    const id = executionIdentity(row);
    switch (update.phase) {
      case "heartbeat":
        await db.query(
          "UPDATE tasks SET lease_expires_at=clock_timestamp()+interval '30 seconds' WHERE id=$1",
          [taskId],
        );
        return "ok";
      case "progress":
        await draftEvent(
          db,
          taskId,
          row.turn,
          update.step,
          row.checkpoint.proposal?.id ?? row.checkpoint.draftRevision ?? null,
          { executionId: row.id, toolCallId: row.tool_call_id },
        );
        return "ok";
      case "output":
        if (row.phase !== "running") return "lost";
        if (row.batch >= update.batch) return "ok";
        await db.query("UPDATE conversation_executions SET batch=$2 WHERE id=$1", [
          row.id,
          update.batch,
        ]);
        await insertEvent(db, taskId, "execution", {
          ...id,
          phase: "output",
          text: sanitizeExecutionText(update.text) || "[redacted]",
          stream: update.stream,
        });
        return "ok";
      default:
        if (
          !BEFORE[update.phase].includes(row.phase) ||
          (update.phase === "running" && update.actualSha !== row.revision.sha)
        )
          return "lost";
        await db.query("UPDATE conversation_executions SET phase=$2 WHERE id=$1", [
          row.id,
          update.phase,
        ]);
        await insertEvent(db, taskId, "execution", { ...id, ...update });
        return "ok";
    }
  });
}

/** A new workspace is checked out and set up. A kept one goes straight to the command. */
const BEFORE = {
  checkout: ["provisioning"],
  setup: ["checkout", "setup"],
  reused: ["provisioning"],
  running: ["checkout", "setup", "reused"],
};

async function finishExecution(
  db: Db,
  row: ExecutionRow,
  repo: Repo | null,
  update: Extract<ExecutionUpdate, { phase: "finish" }>,
) {
  const { checkpoint } = row;
  const result = repo ? update.result : failedExecution("access");
  if (result.setupFailure && result.failure !== "setup") return "lost";
  if (row.phase !== "running") {
    // A preparation receipt never supplies command evidence.
    result.exitCode = null;
    result.durationMs = null;
    result.stdout = result.stderr = "";
    result.truncated = false;
  } else if (result.failure === "setup") return "lost";
  result.stdout = sanitizeExecutionText(result.stdout);
  result.stderr = sanitizeExecutionText(result.stderr);
  if (result.actualSha && result.actualSha !== row.revision.sha) return "lost";
  if (!result.failure && (row.phase !== "running" || !result.actualSha || result.exitCode === null))
    return "lost";
  if (
    checkpoint.proposal &&
    !result.failure &&
    (update.captured !== checkpoint.proposal.digest || result.exitCode !== 0)
  )
    return "lost";
  // An edit saves what the model proposed. A command saves what it left in
  // the checkout, on the same terms: a writable repository and an unmoved branch.
  const left =
    repo &&
    !repo.readOnly &&
    row.phase === "running" &&
    !checkpoint.edit &&
    !checkpoint.baseline &&
    checkpoint.headSha === row.revision.sha &&
    (!result.failure || result.failure === "timeout")
      ? update.draft
      : undefined;
  const saved = result.failure ? left : (checkpoint.proposal ?? left);
  if (saved) {
    const start = Date.now();
    await saveCheckpoint(db, row, saved);
    await draftEvent(db, row.task_id, row.turn, "checkpoint", saved.id, {
      executionId: row.id,
      toolCallId: row.tool_call_id,
      persistenceMs: Date.now() - start,
    });
  } else if (update.draft) {
    // Nothing was saved, so the receipt must not say that anything was.
    delete result.changes;
  }
  await closeExecution(db, row, result);
  return "ok";
}

/** False: the publication is no longer this process's to continue. */
export async function publicationUpdate(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  lease: string,
  change: PublicationUpdate,
) {
  return transaction(pool, async (db) => {
    const task = await lockTask(db, taskId);
    return !!task.publication_id && new Publications(db, task).update(worker, lease, change);
  });
}

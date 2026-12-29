import {
  commandSchema,
  editSchema,
  type ExecutionCheckpoint,
  type ExecutionPlace,
  type ExecutionReceipt,
  type ExecutionRequest,
  type ExecutionResult,
  inFolder,
  parseState,
  plansOnly,
  StoreError,
  validateContent,
} from "@af/core";
import { workingElsewhere } from "./chat-repositories";
import type { Db } from "./db";
import { conflict, draftEvent, versions } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { latest, pushOf } from "./publications";
import { accessibleRepo, taskRepo } from "./repositories";
import { executionIdentity, type ExecutionRow, type TaskRow, toJson } from "./rows";

// The commands and edits that a turn asks the service to run.

/** Queues a command or an edit for the turn. False when this turn already asked for it. */
export async function requestExecution(
  db: Db,
  task: TaskRow,
  update: {
    request: ExecutionRequest;
    checkpoint: ExecutionCheckpoint;
    headSha: string;
    slug: string;
  },
): Promise<boolean> {
  const { request, checkpoint, slug, headSha } = update;
  const { place } = request;
  const state = parseState(task.state);
  const { intent, turn } = state;
  if (task.options.setupEnvironment || (intent && intent !== "edit")) conflict();
  // The turn has no tools for this. A push that a button asked for goes on whatever the mode is.
  if (plansOnly(state) && !(await pushOf(db, task.id, turn))) conflict();
  /** The chat as the repository of this command or edit sees it. */
  const at = place ? await workingElsewhere(db, task, place.repository) : task;
  const repo = at && (await taskRepo(db, at));
  const { baseSha, baseBranch } = parseState(at?.state);
  if (
    !at ||
    !repo ||
    repo.slug !== slug ||
    repo.tlaId !== at.tla_id ||
    repo.scmProvider !== request.revision.provider ||
    baseSha !== request.revision.sha ||
    baseBranch !== request.revision.ref
  )
    throw new StoreError("conflict", "Repository access changed.");
  const { active, partial } = await versions(db, at, turn);
  if (!request.edit && place) await checkPlaces(db, task, turn, place.repositories ?? []);
  if (
    active?.id !== request.draftRevision ||
    active?.digest !== request.digest ||
    Boolean(request.edit) !== Boolean(checkpoint.proposal)
  )
    conflict();
  if (request.baseline) {
    const drafted = active ?? place?.repositories?.some(({ draft }) => draft);
    if (!drafted || request.edit) conflict();
    const failed = await db.query(
      `SELECT 1 FROM conversation_executions WHERE task_id=$1 AND turn=$2 AND operation=$3
      AND checkpoint->>'digest' IS NOT DISTINCT FROM $4
      AND checkpoint#>'{place,repositories}' IS NOT DISTINCT FROM $5::jsonb
      AND NOT checkpoint?'baseline' AND completed_at IS NOT NULL
      AND NOT result?'failure' AND (result->>'exitCode')::int <> 0`,
      [
        task.id,
        turn,
        request.operation,
        active?.digest ?? null,
        place?.repositories ? toJson(place.repositories) : null,
      ],
    );
    if (!failed.rowCount) conflict();
  }
  if (request.edit) {
    // Only on the branch the chat pushes to itself are commits it has not read in the way.
    const moved =
      headSha !== request.revision.sha &&
      (await latest(db, at, true))?.receipt.branch === baseBranch;
    if (!checkpoint.editAllowed || moved || (partial && partial.turn !== turn)) conflict();
    editSchema.parse(request.edit);
    validateContent(request.revision, checkpoint.proposal!);
  }
  const { rows } = await db.query<ExecutionRow>(
    `INSERT INTO conversation_executions (task_id,turn,tool_call_id,requester_id,repo_id,slug,revision,operation,checkpoint,phase)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued') ON CONFLICT DO NOTHING RETURNING *`,
    [
      task.id,
      turn,
      request.toolCallId,
      task.requester_id,
      repo.id,
      slug,
      toJson(request.revision),
      toJson(commandSchema.parse(request.operation)),
      toJson({
        ...checkpoint,
        headSha,
        place,
        edit: request.edit,
        baseline: request.baseline,
        digest: active?.digest,
        draftRevision: active?.id,
      }),
    ],
  );
  const row = rows[0];
  if (!row) return false;
  await db.query(
    "UPDATE tasks SET status='queued',execution_id=$2,locked_by=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1",
    [task.id, row.id],
  );
  const id = executionIdentity(row);
  if (request.edit)
    await draftEvent(db, task.id, turn, "requested", checkpoint.proposal!.id, {
      executionId: row.id,
      toolCallId: row.tool_call_id,
      files: request.edit.edits.map(({ path, action }) => ({
        path: inFolder(place?.folder, path),
        action,
      })),
    });
  await insertEvent(db, task.id, "execution", {
    ...id,
    phase: "requested",
    operation: request.operation,
    headSha,
    ...(place && { folder: place.folder }),
    requestedMs: Math.max(0, Date.now() - checkpoint.startedAt),
  });
  await insertEvent(db, task.id, "execution", { ...id, phase: "queued" });
  await notifyQueued(db);
  return true;
}

/** A command runs over the drafts that its turn was told of, in every repository of the chat. */
async function checkPlaces(
  db: Db,
  task: TaskRow,
  turn: number,
  places: NonNullable<ExecutionPlace["repositories"]>,
) {
  const held = new Set([task.repo_id, ...(task.options.contextRepos ?? []).map(({ id }) => id)]);
  if (places.length !== held.size) conflict();
  for (const { id, draft } of places) {
    if (!held.delete(id)) conflict();
    const { active } = await versions(db, { id: task.id, repo_id: id }, turn);
    if (active?.id !== draft?.id || active?.digest !== draft?.digest) conflict();
  }
}

/** What the turn left off with, and what the chat ran last, oldest first. */
export async function executionContext(db: Db, taskId: string, turn: number) {
  const { rows } = await db.query<ExecutionRow>(
    `SELECT * FROM conversation_executions
     WHERE task_id=$1 AND completed_at IS NOT NULL ORDER BY created_at DESC LIMIT 14`,
    [taskId],
  );
  const command = rows[0]?.turn === turn ? rows[0] : undefined;
  const pushed = await pushOf(db, taskId, turn);
  const push = pushed && {
    toolCallId: pushed.resumes.toolCallId,
    folder: pushed.resumes.checkpoint.place?.folder,
    receipt: pushed.receipt,
    completedAt: Date.parse(pushed.receipt.updatedAt),
  };
  // The turn goes on from whichever it stopped for last.
  const checkpoint =
    push && push.completedAt > (command?.completed_at.getTime() ?? 0)
      ? pushed.resumes.checkpoint
      : command?.checkpoint;
  const receipts: ExecutionReceipt[] = rows.reverse().map((row) => ({
    edit: row.checkpoint.edit,
    baseline: row.checkpoint.baseline,
    digest: row.checkpoint.digest,
    draftRevision: row.checkpoint.draftRevision,
    turn: row.turn,
    toolCallId: row.tool_call_id,
    operation: row.operation,
    revision: row.revision,
    result: row.result,
    completedAt: row.completed_at.getTime(),
    headSha: row.checkpoint.headSha,
    repository: row.repo_id,
    ...(row.checkpoint.place && { place: row.checkpoint.place }),
  }));
  return { checkpoint, receipts, push };
}

/** The command or edit the chat waits for. */
export async function queuedExecution(db: Db, { execution_id }: TaskRow) {
  if (!execution_id) return;
  const { rows } = await db.query<ExecutionRow>(
    "SELECT * FROM conversation_executions WHERE id=$1",
    [execution_id],
  );
  return rows[0];
}

/** The repository to run in, while its requester may still use all that are in the box. */
export async function executionRepo(db: Db, row: ExecutionRow) {
  const repo = await accessibleRepo(db, row.requester_id, row.repo_id);
  if (repo?.slug !== row.slug || repo.scmProvider !== row.revision.provider) return null;
  for (const { id } of row.checkpoint.place?.repositories ?? [])
    if (id !== row.repo_id && !(await accessibleRepo(db, row.requester_id, id))) return null;
  return repo;
}

/** How a command or an edit ended that has no result of its own. */
export const failedExecution = (failure: ExecutionResult["failure"]): ExecutionResult => ({
  failure,
  // Only a lost lease ends an execution this way here.
  ...(failure === "infrastructure" && { boxFailure: "interrupted" }),
  exitCode: null,
  stdout: "",
  stderr: "",
  durationMs: null,
  truncated: false,
  warm: false,
  timing: {},
});

/** Records how it ended and gives the chat back to its turn, unless the turn was stopped. */
export async function closeExecution(
  db: Db,
  row: ExecutionRow,
  result: ExecutionResult,
  cancel = false,
) {
  if (row.phase === "running" && (result.failure === "uncertain" || cancel)) {
    // A lost runner cannot send its final buffer. Keep the already accepted
    // evidence without inferring an exit status or a duration from the lease.
    const { rows } = await db.query<{ stream: "stdout" | "stderr"; text: string }>(
      `SELECT payload->>'stream' AS stream,payload->>'text' AS text FROM task_events
        WHERE task_id=$1 AND type='execution' AND payload->>'executionId'=$2
          AND payload->>'phase'='output' ORDER BY seq LIMIT 32`,
      [row.task_id, row.id],
    );
    for (const stream of ["stdout", "stderr"] as const) {
      if (!result[stream])
        result[stream] = rows
          .filter((r) => r.stream === stream)
          .map((r) => r.text)
          .join("")
          .slice(-8192)
          .replace(/\p{Cs}/gu, "�");
    }
    result.actualSha = row.revision.sha;
    result.truncated = true;
  }
  const phase = cancel
    ? "cancelled"
    : result.failure === "expired"
      ? "expired"
      : result.failure
        ? "failed"
        : "completed";
  await db.query(
    "UPDATE conversation_executions SET phase=$2,result=$3,checkpoint=checkpoint-'proposal',completed_at=clock_timestamp(),lease=NULL WHERE id=$1",
    [row.id, phase, toJson(result)],
  );
  const id = executionIdentity(row);
  if (result.failure && (row.checkpoint.edit || result.failure === "restore"))
    await draftEvent(db, row.task_id, row.turn, "failed", row.checkpoint.draftRevision ?? null, {
      executionId: row.id,
      toolCallId: row.tool_call_id,
    });
  await insertEvent(db, row.task_id, "execution", { ...id, phase, result });
  if (row.worker_id) await insertEvent(db, row.task_id, "execution", { ...id, phase: "released" });
  if (cancel) return;
  await db.query(
    "UPDATE tasks SET execution_id=NULL,status='queued',locked_by=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1",
    [row.task_id],
  );
  await notifyQueued(db);
}

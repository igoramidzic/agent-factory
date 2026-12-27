import { createHash } from "node:crypto";
import type pg from "pg";
import { type ChatAttachment, type NewTask, StoreError, type Task } from "@af/core";
import { type Db, transaction } from "./db";
import { insertMessageEvent, notifyQueued } from "./events";
import { acknowledgeJira } from "./jira";
import { launchProject } from "./projects";
import { checkSources } from "./repositories";
import { mapTask, type TaskRow, toJson } from "./rows";
import { takeSuggestion } from "./suggestions";
import { ACTIVE_TASK, INFERENCE } from "./tasks";
import { claimUploads } from "./uploads";

export async function createTask(
  pool: pg.Pool,
  input: NewTask,
): Promise<Task & { replayed?: boolean }> {
  const { requesterId, requestId, maxActiveTasks } = input;
  return transaction(pool, async (db) => {
    // Serialize with other submissions and review starts, even across API replicas.
    if (requestId || maxActiveTasks !== undefined) {
      await db.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [requesterId]);
    }
    const fingerprint = requestId && identity(input);
    if (requestId) {
      const { rows } = await db.query<TaskRow & { fingerprint: string }>(
        `SELECT t.*, s.fingerprint FROM task_submissions s
         JOIN tasks t ON t.id=s.task_id AND t.requester_id=s.requester_id
         WHERE s.requester_id=$1 AND s.request_id=$2`,
        [requesterId, requestId],
      );
      if (rows[0]) {
        if (rows[0].fingerprint !== fingerprint)
          throw new StoreError("conflict", "This request ID was already used for different work.");
        return { ...mapTask(rows[0]), replayed: true };
      }
    }
    if (maxActiveTasks !== undefined) await checkCapacity(db, requesterId, maxActiveTasks);
    if (input.uploads && input.state) {
      const attachment = await claimUploads(
        db,
        requesterId,
        input.uploads.ids,
        input.uploads.images,
      );
      input = { ...input, state: { ...input.state, attachment } };
    }
    const task = await insertTask(db, input);
    if (input.jiraCommentId) await acknowledgeJira(db, input.jiraCommentId, requesterId, task.id);
    if (input.suggestionId && !(await takeSuggestion(db, requesterId, input.suggestionId, task.id)))
      throw new StoreError("conflict", "This suggestion is no longer open. Refresh the list.");
    if (requestId) {
      await db.query(
        "INSERT INTO task_submissions (requester_id, request_id, task_id, fingerprint) VALUES ($1,$2,$3,$4)",
        [requesterId, requestId, task.id, fingerprint],
      );
    }
    return task;
  });
}

/**
 * What makes a repeated request the same one. Repository aliases resolve to the same target.
 * Generated titles and later changes to the chat do not count.
 */
function identity({ repo, options, ...input }: NewTask): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        repo?.id,
        input.prompt,
        ...(options.workflow ? [{ workflow: options.workflow }] : []),
        ...(input.state?.intent
          ? [
              input.state.intent,
              input.uploads ? { kind: "uploads", ids: input.uploads.ids } : input.state.attachment,
            ]
          : []),
        ...(input.state?.autoSelect ? [{ autoSelect: true }] : []),
        ...(input.state?.planning ? [{ planning: true }] : []),
        options.baseBranch,
        options.pullRequest,
        // Where a setting of the old pipeline was. Without it, earlier fingerprints change.
        null,
        // Keep pre-picker fingerprints identical for requests without a selection.
        ...(options.model ? [options.model] : []),
        ...(options.effort ? [{ effort: options.effort }] : []),
        ...(input.projectId ? [{ projectId: input.projectId }] : []),
        ...(options.setupEnvironment ? [{ setupEnvironment: true }] : []),
        ...(input.environment
          ? [{ environment: [input.environment.id, input.environment.version] }]
          : []),
        ...(options.contextRepos?.length || input.opening?.sources.length
          ? [{ sources: (options.contextRepos ?? input.opening!.sources).map((r) => r.id) }]
          : []),
        ...(input.opening?.sources.some((r) => r.baseBranch)
          ? [{ branches: input.opening.sources.map((r) => r.baseBranch ?? null) }]
          : []),
      ]),
    )
    .digest("hex");
}

/** Throws when this person has as many chats in progress as one may have. */
export async function checkCapacity(db: Db, userId: string, limit: number) {
  const { rows } = await db.query<{ active: number }>(
    `SELECT count(*)::int AS active FROM tasks WHERE requester_id = $1 AND parent_task_id IS NULL
       AND ${ACTIVE_TASK} AND ${INFERENCE}`,
    [userId],
  );
  const { active } = rows[0]!;
  if (active >= limit)
    throw new StoreError(
      "too_many_tasks",
      `You have ${active} chats in progress, which is the limit. Wait for one to finish or cancel one.`,
    );
}

/** What a chat that opens with files and no words is called at first. */
function filesTitle(attachment?: ChatAttachment) {
  const [first, ...others] = attachment?.files ?? [];
  if (!first) return "";
  const name = first.name.length > 90 ? first.name.slice(0, 89).trimEnd() + "…" : first.name;
  if (!others.length) return name;
  return `${name} and ${others.length} more ${others.length === 1 ? "file" : "files"}`;
}

/** Puts a new chat in the queue, in the project and with the environment its request names. */
export async function insertTask(db: Db, input: NewTask): Promise<Task> {
  const { opening } = input;
  const context = [...(input.options.contextRepos ?? []), ...(opening?.sources ?? [])];
  if (opening && input.state) {
    const sources = opening.sources.map(({ id, tlaId, tlaKey, name, slug, baseBranch }) => {
      return { id, tlaId, tla: tlaKey, repo: name, slug, ...(baseBranch && { baseBranch }) };
    });
    input = { ...input, state: { ...input.state, opening: { sources } } };
  }
  if (
    input.options.setupEnvironment &&
    (!input.repo ||
      input.options.workflow !== "conversation" ||
      input.state?.intent !== "ask" ||
      !input.state.pinnedConversation ||
      !input.state.baseSha ||
      input.environment)
  )
    throw new StoreError("invalid", "Environment setup requires a pinned read-only chat.");
  if (input.environment && (!input.repo || input.options.workflow !== "conversation"))
    throw new StoreError("invalid", "Environments require a repository chat.");
  if (input.repo && (input.environment || input.options.setupEnvironment || context.length))
    await checkSources(db, input.requesterId, [input.repo, ...context]);
  const { projectId, snapshot } = await launchProject(db, input.requesterId, input, [
    ...(input.repo ? [input.repo] : []),
    ...context,
  ]);
  const title = input.title || filesTitle(input.state?.attachment);
  const { rows } = await db.query<TaskRow>(
    `INSERT INTO tasks (requester_id, prompt, title, options, tla_id, repo_id, state, project_id, environment, analyst_session_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      input.requesterId,
      input.prompt,
      title,
      JSON.stringify({ startSource: "manual", model: input.defaultModel, ...input.options }),
      input.repo?.tlaId,
      input.repo?.id,
      toJson(input.state),
      projectId,
      toJson(snapshot),
      input.options.workflow === "conversation" ? input.analystSessionId : null,
    ],
  );
  const task = rows[0]!;
  await insertMessageEvent(
    db,
    task.id,
    "task.created",
    { title, intent: input.state?.intent },
    input.state?.attachment,
  );
  await notifyQueued(db);
  return mapTask(task);
}

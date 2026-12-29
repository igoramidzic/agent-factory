import { createHash } from "node:crypto";
import type pg from "pg";
import {
  awaitsApproval,
  type ChatAttachment,
  type MessageTurn,
  parseState,
  type PipelineState,
  type QueuedMessageAction,
  StoreError,
  type Task,
} from "@af/core";
import { moveWork } from "./chat-repositories";
import { type Db, transaction } from "./db";
import { conflict, ensureScope, versions } from "./drafts";
import { insertEvent, insertMessageEvent, notifyQueued } from "./events";
import { latest } from "./publications";
import { accessibleRepo } from "./repositories";
import { reviewTurn } from "./reviews";
import { mapTask, type TaskRow, toJson } from "./rows";
import { ACTIVE_TASK, isTerminal, lockTask, SERVICE, unlocked } from "./tasks";
import { claimUploads } from "./uploads";

/**
 * Whether an unread message should start a turn by itself. A sub-agent's report waits
 * while a sibling is still at work or has a report on its way, so the parent reads them
 * together. A report of a turn the requester drove waits for the parent's next turn.
 */
export const startsTurn = (task: string, after: string) => `EXISTS (
  SELECT 1 FROM task_events m WHERE m.task_id=${task} AND m.type='user.message' AND m.seq>${after}
    AND NOT m.payload ? 'quiet'
    AND (NOT m.payload ? 'report' OR NOT EXISTS (
      SELECT 1 FROM tasks c WHERE c.parent_task_id=${task}
        AND (c.${ACTIVE_TASK} OR c.agent_report IS NOT NULL))))`;

type ReviewFix = Omit<NonNullable<PipelineState["reviewFix"]>, "turn">;

export interface NewMessage {
  /** The same one again is the same message. */
  requestId?: string | undefined;
  turn?: MessageTurn | undefined;
  /** Which version of the chat's repositories the requester saw. */
  scopeVersion?: number | undefined;
  /** Holds the message for the next turn. */
  queue?: boolean | undefined;
  /** The side chat whose request this confirms. */
  sideChatId?: string | undefined;
  /** What of a merge request this asks to fix. */
  fix?: ReviewFix | undefined;
  analystSessionId?: string | undefined;
  imageModels?: readonly string[] | undefined;
}

/**
 * Adds a message to a chat: guidance for the turn in progress, or the start of another. A model or
 * effort sent with it applies from when the message is read. Throws StoreError "conflict" while
 * the chat is being cancelled.
 */
export async function postMessage(
  pool: pg.Pool,
  taskId: string,
  text: string,
  {
    requestId,
    turn,
    scopeVersion,
    queue = false,
    sideChatId,
    fix,
    analystSessionId,
    imageModels = [],
  }: NewMessage = {},
): Promise<Task> {
  return transaction(pool, async (db) => {
    let task = await lockTask(db, taskId);
    if (
      task.options.setupEnvironment &&
      turn &&
      (turn.intent !== "ask" || turn.attachment || turn.planning || turn.approvesPlan)
    )
      conflict();
    if (task.options.reviewOnly || (!isTerminal(task.status) && (await reviewTurn(db, task))))
      throw new StoreError("conflict", "Ask about this merge request in Reviews.");
    const key =
      task.options.workflow === "conversation" || queue || sideChatId ? requestId : undefined;
    if (
      sideChatId &&
      (!key ||
        queue ||
        turn?.model ||
        turn?.effort ||
        turn?.attachment ||
        turn?.planning !== undefined ||
        turn?.approvesPlan)
    )
      throw new StoreError("invalid", "Confirm one side chat request without changing settings.");
    if (turn && !key) throw new StoreError("invalid", "Choose a chat and include a request ID.");
    if (
      fix &&
      (turn?.intent !== "edit" ||
        fix.user !== task.requester_id ||
        fix.input.taskId !== taskId ||
        fix.input.requestId !== key)
    )
      conflict();
    const fingerprint = identity({ turn, scopeVersion, queue, sideChatId, fix });
    if (key && (await alreadySent(db, taskId, key, text, fingerprint))) return mapTask(task);
    // A retried prompt may already have handed off to publication.
    await unlocked(db, task, !fix && !turn?.publicationRevision);
    if (sideChatId) await confirmSideChat(db, taskId, sideChatId, key, text);
    if (fix && isTerminal(task.status)) {
      const target = task.options.contextRepos?.find(({ slug }) => slug === fix.slug);
      if (target) task = await moveWork(db, task, target.id);
    }
    if (!fix && (task.options.scopeVersion ?? 0) !== (scopeVersion ?? 0))
      throw new StoreError("conflict", "The repositories changed. Review them before sending.");
    if (task.status === "running" && task.cancel_requested)
      throw new StoreError("conflict", `task ${taskId} is being cancelled`);
    if (turn?.publicationRevision)
      task = await publishable(db, task, turn, !queue && !sideChatId && !fix);
    if (turn?.approvesPlan) checkApproval(task, turn.approvesPlan);
    await bindAnalystSession(db, task, analystSessionId);
    const planning = turn?.approvesPlan ? false : turn?.planning;
    const metadata = {
      intent: turn?.intent,
      planning,
      approvesPlan: turn?.approvesPlan,
      model: turn?.model,
      effort: turn?.effort,
      ...replaced(task.options, turn),
      fingerprint,
      sideChatId,
    };
    if (!isTerminal(task.status)) {
      // Guidance for the turn in progress, which picks it up while it runs. The row
      // lock orders this against the turn finishing, so a message that lands just
      // after its last look starts another turn.
      if (fix) conflict();
      const now = parseState(task.state);
      if (turn && (turn.intent !== now.intent || turn.attachment))
        throw new StoreError(
          "conflict",
          "Wait for the current turn to finish before attaching files or asking for another kind of work.",
        );
      // What a turn may do is settled when it begins, so a message that switches plan mode waits
      // for the next one.
      const waits = queue || (planning !== undefined && planning !== !!now.planning);
      if (!waits) task = await choose(db, task, turn, imageModels);
      await insertEvent(db, taskId, waits ? "message.queued" : "user.message", {
        text,
        ...(!waits && { steer: true }),
        requestId: key,
        ...metadata,
      });
      return mapTask(task);
    }
    const attachment =
      turn?.attachment?.kind === "uploads"
        ? await claimUploads(
            db,
            task.requester_id,
            turn.attachment.ids,
            imageModels.includes(turn.model ?? task.options.model ?? ""),
          )
        : turn?.attachment;
    const state = task.options.workflow === "conversation" ? parseState(task.state) : undefined;
    if (state && (turn || state.intent)) {
      delete state.reviewFix;
      if (fix) {
        await checkFix(db, task, fix);
        state.reviewFix = { ...fix, turn: state.turn + 1 };
      }
      state.intent = turn?.intent ?? state.intent;
      state.autoSelect = turn?.autoSelect;
      state.publicationRevision = turn?.publicationRevision;
      state.createRequest = turn?.publicationRevision ? turn.createRequest : undefined;
      state.attachment = attachment;
      if (turn?.approvesPlan && state.proposedPlan)
        state.proposedPlan = { ...state.proposedPlan, approved: state.turn + 1 };
      await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [taskId, toJson(state)]);
    }
    return followUp(db, taskId, text, key, metadata, attachment);
  });
}

/** Throws unless the chat has stopped and waits for a decision on exactly this plan. */
function checkApproval(task: TaskRow, seq: number) {
  const state = parseState(task.state);
  if (!isTerminal(task.status) || !awaitsApproval(state) || state.proposedPlan?.seq !== seq)
    throw new StoreError(
      "conflict",
      "The chat went on since this plan. Review where it is now before approving anything.",
    );
}

type Choice = Pick<MessageTurn, "model" | "effort">;

/** The chat's model and thinking, each where a message brings another. */
const replaced = (current: Choice = {}, chosen: Choice = {}) => ({
  previousModel: (chosen.model && chosen.model !== current.model && current.model) || undefined,
  previousEffort:
    (chosen.effort && chosen.effort !== current.effort && current.effort) || undefined,
});

/**
 * Gives a chat at work the model and thinking sent with a message. The turn in progress takes them
 * up when it reads that message. One that ends before then leaves them to the next.
 */
async function choose(
  db: Db,
  task: TaskRow,
  { model, effort }: Choice = {},
  imageModels: readonly string[],
): Promise<TaskRow> {
  if (!model && !effort) return task;
  if (
    model &&
    model !== task.options.model &&
    !imageModels.includes(model) &&
    parseState(task.state).attachment?.files.some((file) => file.kind === "image")
  )
    throw new StoreError(
      "conflict",
      "This model can’t see the images that the current reply is about. Queue the message to switch on the next turn.",
    );
  const { rows } = await db.query<TaskRow>(
    "UPDATE tasks SET options=options || $2::jsonb, updated_at=now() WHERE id=$1 RETURNING *",
    [task.id, toJson({ model, effort })],
  );
  return rows[0]!;
}

/** The same words in another scope or for another purpose are a different message. */
function identity(message: {
  turn: MessageTurn | undefined;
  scopeVersion: number | undefined;
  queue: boolean;
  sideChatId: string | undefined;
  fix: ReviewFix | undefined;
}) {
  const { turn, scopeVersion, queue, sideChatId, fix } = message;
  // Preserve legacy v0 retry keys.
  if (!queue && !turn && !scopeVersion && !sideChatId) return;
  const parts = sideChatId
    ? ["sideChat", sideChatId, turn, scopeVersion]
    : queue
      ? ["queue", turn, scopeVersion]
      : fix
        ? [turn, fix.input]
        : scopeVersion
          ? [turn, scopeVersion]
          : turn;
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Whether this is a retry of a message the chat has. Throws when its ID was another's. */
async function alreadySent(
  db: Db,
  taskId: string,
  requestId: string,
  text: string,
  fingerprint: string | undefined,
) {
  const prior = await db.query<{ text: string; fingerprint: string | null }>(
    `SELECT payload->>'text' AS text, payload->>'fingerprint' AS fingerprint FROM task_events
     WHERE task_id=$1 AND type IN ('user.message','message.queued') AND payload ? 'requestId' AND payload->>'requestId'=$2`,
    [taskId, requestId],
  );
  const [sent] = prior.rows;
  if (!sent) return false;
  if (sent.text !== text || (sent.fingerprint ?? undefined) !== fingerprint)
    throw new StoreError("conflict", "This request ID already belongs to another message.");
  return true;
}

/**
 * Bind confirmation to the actual preview, in the same transaction as the ordinary
 * steer/follow-up. A retry was recognized before this, even after a reload.
 */
async function confirmSideChat(
  db: Db,
  taskId: string,
  chatId: string,
  requestId: string | undefined,
  text: string,
) {
  const result = await db.query(
    `UPDATE side_chat_turns SET sent=true WHERE task_id=$1 AND chat_id=$2 AND id=$3
     AND NOT sent AND (CASE WHEN kind='request' THEN text ELSE question END)=$4`,
    [taskId, chatId, requestId, text],
  );
  if (!result.rowCount)
    throw new StoreError("conflict", "This side chat request is unavailable or already sent.");
}

/**
 * The chat, working where the draft to publish was made. Throws unless it can be published now.
 * `direct`: the message was neither queued nor sent from elsewhere.
 */
async function publishable(db: Db, chat: TaskRow, turn: MessageTurn, direct: boolean) {
  const { publicationRevision: revision, intent, attachment } = turn;
  let task = chat;
  if (isTerminal(task.status)) {
    // Asked for from Changes, where any of the chat's repositories can be shown.
    const { rows } = await db.query<{ repo_id: string }>(
      "SELECT repo_id FROM private_drafts WHERE task_id=$1 AND id=$2",
      [task.id, revision],
    );
    if (rows[0]) task = await moveWork(db, task, rows[0].repo_id);
  }
  const { current, partial } = await versions(db, task);
  if (
    !direct ||
    intent !== "edit" ||
    attachment ||
    !isTerminal(task.status) ||
    task.options.workflow !== "conversation" ||
    partial ||
    !current?.files.length ||
    current.id !== revision
  )
    throw new StoreError("conflict", "Review the current draft before requesting publication.");
  return task;
}

/** Throws unless the chat is still at the commit it published for the merge request to fix. */
async function checkFix(db: Db, task: TaskRow, fix: ReviewFix) {
  const { pin } = fix.input;
  const state = parseState(task.state);
  const { current, partial } = await versions(db, task);
  const repo = ensureScope(
    task,
    task.repo_id ? await accessibleRepo(db, fix.user, task.repo_id) : null,
    current,
  );
  const published = (await latest(db, task, true))?.receipt;
  if (
    partial ||
    repo.readOnly ||
    repo.scmProvider !== "gitlab" ||
    repo.slug !== fix.slug ||
    !state.pinnedConversation ||
    state.baseSha !== pin.head ||
    state.baseBranch !== pin.source ||
    published?.base.provider !== "gitlab" ||
    published.actor !== fix.user ||
    published.commit !== pin.head ||
    published.branch !== pin.source ||
    published.target !== pin.target ||
    published.link?.url !== fix.url ||
    published.link.number !== pin.iid
  )
    throw new StoreError(
      "conflict",
      "Check the linked chat, draft and published head before requesting a fix.",
    );
}

// Serialize with the queue under lockTask. A fresh turn can adopt the sending
// login. A mixed-session turn loses delegation until the next idle follow-up.
export async function bindAnalystSession(db: Db, task: TaskRow, sessionId?: string) {
  if (task.options.workflow !== "conversation" || task.analyst_session_id === (sessionId ?? null))
    return;
  const next = isTerminal(task.status) ? sessionId : null;
  if (next || task.analyst_session_id)
    await db.query("UPDATE tasks SET analyst_session_id=$2 WHERE id=$1", [task.id, next]);
}

// The task lock serializes individual actions with delivery. The batch
// event closes the stack independently of the agent's steering cursor.
export async function pendingMessages(db: Db, taskId: string) {
  const { rows } = await db.query<{
    seq: string;
    payload: Choice & Pick<MessageTurn, "planning"> & { text: string };
  }>(
    `SELECT q.seq, q.payload || COALESCE((
       SELECT jsonb_build_object('text', e.payload->>'text')
       FROM task_events e WHERE e.task_id=q.task_id AND e.type='message.edited'
         AND e.seq > q.seq AND e.payload->>'queuedSeq'=q.seq::text
       ORDER BY e.seq DESC LIMIT 1
     ), '{}'::jsonb) AS payload FROM task_events q
     WHERE q.task_id=$1 AND q.type='message.queued' AND q.seq > COALESCE((
       SELECT max(seq) FROM task_events WHERE task_id=$1 AND
         (type='task.cancelled' OR (type='user.message' AND payload ? 'queuedCount'))
     ), 0) AND NOT EXISTS (
       SELECT 1 FROM task_events WHERE task_id=$1 AND seq > q.seq
         AND type IN ('message.removed','user.message') AND payload->>'queuedSeq'=q.seq::text
     ) ORDER BY q.seq`,
    [taskId],
  );
  return rows;
}

export async function actOnQueuedMessage(
  pool: pg.Pool,
  taskId: string,
  input: QueuedMessageAction,
  analystSessionId?: string,
  imageModels: readonly string[] = [],
): Promise<Task> {
  const { seq, action } = input;
  return transaction(pool, async (db) => {
    let task = await lockTask(db, taskId);
    await unlocked(db, task, true);
    if (isTerminal(task.status) || task.cancel_requested)
      throw new StoreError("conflict", "The task is no longer accepting this action.");
    const message = (await pendingMessages(db, taskId)).find((row) => Number(row.seq) === seq);
    if (!message) throw new StoreError("conflict", "This message is no longer queued.");
    if (action !== "remove") await bindAnalystSession(db, task, analystSessionId);
    if (action === "edit")
      await insertEvent(db, taskId, "message.edited", { queuedSeq: seq, text: input.text });
    else if (action === "steer") {
      const { text, model, effort, planning } = message.payload;
      if (planning !== undefined && planning !== !!parseState(task.state).planning)
        throw new StoreError(
          "conflict",
          "This message switches plan mode, so it waits for the next turn.",
        );
      const previous = replaced(task.options, { model, effort });
      task = await choose(db, task, { model, effort }, imageModels);
      await insertEvent(db, taskId, "user.message", {
        text,
        steer: true,
        queuedSeq: seq,
        model,
        effort,
        ...previous,
      });
    } else await insertEvent(db, taskId, "message.removed", { queuedSeq: seq });
    return mapTask(task);
  });
}

export async function flushQueue(db: Db, taskId: string) {
  const rows = await pendingMessages(db, taskId);
  if (!rows.length) return;
  // A batch is one turn. Only the last explicit choices still in the queue count.
  const choice = {
    model: rows.findLast((row) => row.payload.model)?.payload.model,
    effort: rows.findLast((row) => row.payload.effort)?.payload.effort,
  };
  const planning = rows.findLast((row) => row.payload.planning !== undefined)?.payload.planning;
  // A message sent while they waited may have changed the settings since.
  const chat = await db.query<{ options: Choice }>("SELECT options FROM tasks WHERE id=$1", [
    taskId,
  ]);
  await insertEvent(db, taskId, "user.message", {
    text: rows.map((row) => row.payload.text).join("\n\n"),
    queuedCount: rows.length,
    ...replaced(chat.rows[0]?.options, choice),
    ...choice,
    planning,
  });
  return { ...choice, planning };
}

// The message and the requeue commit together: a turn can never start without
// seeing what it was started for.
export async function followUp(
  db: Db,
  taskId: string,
  text: string,
  requestId?: string,
  metadata?: Record<string, unknown> & NextTurn,
  attachment?: ChatAttachment,
): Promise<Task> {
  const queued = await flushQueue(db, taskId);
  await insertMessageEvent(
    db,
    taskId,
    "user.message",
    {
      text,
      requestId,
      ...metadata,
    },
    attachment,
  );
  return requeue(db, taskId, {
    model: metadata?.model ?? queued?.model,
    effort: metadata?.effort ?? queued?.effort,
    planning: metadata?.planning ?? queued?.planning,
  });
}

/** What a message changes for the turn it starts and those after. The rest stays as it is. */
type NextTurn = Choice & Pick<MessageTurn, "planning">;

export async function requeue(
  db: Db,
  taskId: string,
  { planning, ...choice }: NextTurn = {},
): Promise<Task> {
  const { rows } = await db.query<TaskRow>(
    `UPDATE tasks SET status = 'queued', error = NULL, finished_at = NULL,
                      cancel_requested = false, attempts = 0,
                      state = CASE WHEN ${SERVICE} THEN jsonb_set(
                        CASE WHEN state->>'pinnedConversation'='true' THEN state ELSE state || '{"baseBranch":null,"baseSha":null}'::jsonb END,
                        '{turn}', to_jsonb(coalesce((state->>'turn')::int,1)+1)) || $3::jsonb ELSE state END,
                      options = options || $2::jsonb,
                      locked_by = NULL, lease_expires_at = NULL, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [taskId, toJson(choice), toJson({ planning })],
  );
  await insertEvent(db, taskId, "task.status", { status: "queued" });
  await notifyQueued(db);
  return mapTask(rows[0]!);
}

import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  type AgentContext,
  type Checklist,
  checklistSchema,
  closeWith,
  type ConversationTiming,
  type DiscoveryRepository,
  type FileCitation,
  type JiraProposals,
  type ModelUsage,
  parseState,
  type Plan,
  planSchema,
  type PublicationOffer,
  type RepositoryRevision,
  type RepositoryToolActivity,
  type RequestReplies,
  type ReviewAnswer,
  StoreError,
  turnFailureMessage,
} from "@af/core";
import { cancelTask } from "./cancel";
import { draftRepository, saveTurnDraft } from "./chat-changes";
import { moveWork } from "./chat-repositories";
import { type Db, transaction } from "./db";
import { conflict, draftEvent, interruptedDraft, sameDraft, versions } from "./drafts";
import { insertEvent, notifyQueued } from "./events";
import { requestExecution } from "./executions";
import { flushQueue, requeue, startsTurn } from "./messages";
import { propose } from "./proposals";
import { latest, needsPreview, type PausedTurn, Publications } from "./publications";
import { reviewTurn } from "./reviews";
import { type TaskRow, toJson } from "./rows";
import { leaveReport } from "./subagents";
import { held, lockTask, working } from "./tasks";
import { keepUnfinished, saveTranscript, withAnswer } from "./transcripts";

type Failed = { kind: "failed"; through: number; reason?: string };
type Completed = {
  kind: "complete";
  /** The last message the answer takes into account. */
  through: number;
  /** What the turn left in each repository it changed. */
  saveDrafts?: string[];
  promptSuggestion?: string;
  /** What a turn in plan mode proposes to do. */
  plan?: Plan;
  publicationOffer?: PublicationOffer;
  jiraProposals?: JiraProposals;
  requestReplies?: RequestReplies;
  workIn?: DiscoveryRepository;
  continueRequest?: string;
  chooseRepository?: true;
  connect?: "gitlab";
  messages: unknown;
  text: string;
  usage: ModelUsage;
  revision?: RepositoryRevision;
  citations?: FileCitation[];
  timing?: ConversationTiming;
};
type Review = { kind: "review"; answer?: ReviewAnswer; usage?: ModelUsage };
type Revision = { kind: "revision"; revision: RepositoryRevision; pin?: boolean; slug?: string };

/** What a running turn writes to its chat. */
export type TurnUpdate =
  | ({ kind: "execute" } & Parameters<typeof requestExecution>[2])
  | {
      kind: "draft";
      phase: "conflict" | "saving";
      headSha: string | null;
      revision: string | null;
    }
  | Review
  | { kind: "delta"; text: string }
  | { kind: "note"; text: string }
  | { kind: "context"; context: AgentContext }
  | Revision
  | { kind: "activity"; activity: RepositoryToolActivity }
  | { kind: "checklist"; checklist: Checklist }
  | Completed
  | Failed
  | { kind: "shutdown" };

/**
 * Every streamed batch and the final checkpoint are fenced by this attempt's lease.
 * False: the turn is no longer this worker's to continue.
 */
export async function writeConversation(
  pool: pg.Pool,
  taskId: string,
  workerId: string,
  update: TurnUpdate,
): Promise<boolean> {
  return transaction(pool, async (db) => {
    const task = await held(db, taskId, workerId);
    if (!task) return false;
    if (task.cancel_requested) {
      await cancelTask(db, taskId);
      return false;
    }
    if (update.kind === "shutdown") {
      await db.query(
        `UPDATE tasks SET status='queued', locked_by=NULL, lease_expires_at=NULL,
        updated_at=now() WHERE id=$1`,
        [taskId],
      );
      await insertEvent(db, taskId, "task.status", { status: "queued" });
      await notifyQueued(db);
      return true;
    }
    const state = parseState(task.state);
    const { turn } = state;
    const messageId = "answer-" + turn;
    const review = await reviewTurn(db, task);
    if (update.kind === "review" ? !review : review || task.options.reviewOnly) conflict();
    switch (update.kind) {
      case "review":
        await answerReview(db, task, update);
        return true;
      case "execute":
        return requestExecution(db, task, update);
      case "revision":
        return readFrom(db, task, update);
      case "complete":
        await completeTurn(db, task, update);
        return true;
      case "failed":
        await failTurn(db, task, update);
        return true;
      case "context":
        await insertEvent(db, taskId, "task.log", { kind: "agent.context", ...update.context });
        return true;
      case "draft": {
        const { phase, revision, headSha } = update;
        await draftEvent(db, taskId, turn, phase, revision, { headSha });
        return true;
      }
      case "activity":
        await insertEvent(db, taskId, "agent.tool", {
          role: "author",
          messageId,
          ...update.activity,
        });
        return true;
      case "checklist": {
        const checklist = checklistSchema.parse(update.checklist);
        // Kept with the turn too: a run that starts again has to go on from it.
        await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [
          taskId,
          toJson({ ...state, checklist: { ...checklist, turn } }),
        ]);
        await insertEvent(db, taskId, "agent.checklist", {
          role: "author",
          messageId,
          ...checklist,
        });
        return true;
      }
      default:
        await insertEvent(db, taskId, "agent.message", {
          role: "author",
          messageId,
          text: update.text,
          ...(update.kind === "note" && { note: true }),
        });
        return true;
    }
  });
}

/** The answer stays with the review. The chat's own history says only that there is one. */
async function answerReview(db: Db, task: TaskRow, { answer, usage }: Review) {
  const { turn } = parseState(task.state);
  const error = answer ? null : "Could not finish the review. Refresh Reviews and try again.";
  if (answer)
    await db.query("UPDATE private_reviews SET answer=$3 WHERE task_id=$1 AND turn=$2", [
      task.id,
      turn,
      answer,
    ]);
  await db.query(
    `UPDATE tasks SET status=$2,error=$3,locked_by=NULL,lease_expires_at=NULL,
    updated_at=now(),finished_at=now() WHERE id=$1`,
    [task.id, answer ? "completed" : "failed", error],
  );
  if (answer)
    await insertEvent(db, task.id, "task.completed", {
      turn,
      messageId: "answer-" + turn,
      summary: "Conversation available in Reviews.",
      usage,
    });
  else await insertEvent(db, task.id, "task.failed", { error });
}

/** The commit the turn reads. With `pin`, the chat stays on it. */
async function readFrom(db: Db, task: TaskRow, { revision, pin, slug }: Revision) {
  const state = parseState(task.state);
  // A replacement lease for the same turn resumes at the original commit.
  if (state.baseSha && state.baseSha !== revision.sha) return false;
  await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [
    task.id,
    toJson({
      ...state,
      ...(pin && {
        pinnedConversation: true,
        ...(slug && { pinnedSlug: slug, pinnedProvider: revision.provider }),
      }),
      baseBranch: revision.ref,
      baseSha: revision.sha,
    }),
  ]);
  await insertEvent(db, task.id, "repo.resolved", {
    messageId: "answer-" + state.turn,
    revision,
  });
  return true;
}

async function completeTurn(db: Db, task: TaskRow, update: Completed) {
  const state = parseState(task.state);
  const { turn } = state;
  // Only a first push that nobody asked to open a request for ends in a preview.
  const previews = !!state.publicationRevision && (await needsPreview(db, task));
  for (const id of update.saveDrafts ?? []) await saveTurnDraft(db, task, id);
  await interruptedDraft(db, task.id);
  const offer = await standingOffer(db, task, update.publicationOffer);
  const proposed = await propose(db, task.id, turn, {
    jira: update.jiraProposals,
    replies: update.requestReplies,
  });
  const plan = update.plan && planSchema.parse(update.plan);
  const answer = proposed.text ? closeWith(update.text, proposed.text) : update.text;
  await saveTranscript(
    db,
    task.id,
    proposed.text ? withAnswer(update.messages, answer) : update.messages,
  );
  await endTurn(db, task, update.through, null);
  const { seq } = await insertEvent(db, task.id, "task.completed", {
    turn,
    messageId: "answer-" + turn,
    summary: answer,
    plan,
    promptSuggestion: update.promptSuggestion,
    ...(proposed.offer && { proposalOffer: proposed.offer }),
    workIn: update.workIn,
    continueRequest: update.continueRequest,
    chooseRepository: update.chooseRepository,
    connect: update.connect,
    usage: update.usage,
    revision: update.revision,
    citations: update.citations,
    timing: update.timing,
    publicationOffer: previews ? undefined : offer,
  });
  // Its text stays with the answer, once. The chat itself only knows which plan is the latest.
  if (plan)
    await db.query("UPDATE tasks SET state=jsonb_set(state,'{proposedPlan}',$2) WHERE id=$1", [
      task.id,
      toJson({ seq, turn }),
    ]);
  await leaveReport(db, task, "completed", answer, update.through);
  const again = await continueUnread(db, task.id, update.through);
  // Under the task lock that completed the turn, so no later message can start another push.
  if (!again && previews && offer && state.publicationRevision === offer.revision)
    await submitOffer(db, await lockTask(db, task.id), offer);
}

async function failTurn(db: Db, task: TaskRow, { reason, through }: Failed) {
  const previews = parseState(task.state).publicationRevision && (await needsPreview(db, task));
  const error = previews
    ? "Could not prepare publication. Check the saved draft and repository access before retrying."
    : turnFailureMessage(reason);
  await interruptedDraft(db, task.id);
  await keepUnfinished(db, task, turnFailureMessage(reason), through);
  await endTurn(db, task, through, error);
  await insertEvent(db, task.id, "task.failed", { error });
  await leaveReport(db, task, "failed", error, through);
  await continueUnread(db, task.id, through);
}

/** Releases the chat. What its requester asked of this turn alone does not carry over. */
async function endTurn(db: Db, task: TaskRow, lastMessageSeq: number, error: string | null) {
  const state = parseState(task.state);
  delete state.attachment;
  delete state.publicationRevision;
  delete state.createRequest;
  delete state.reviewFix;
  delete state.autoSelect;
  await db.query(
    `UPDATE tasks SET status=$2, error=$3, state=$4, locked_by=NULL, lease_expires_at=NULL,
    updated_at=now(), finished_at=now() WHERE id=$1`,
    [task.id, error === null ? "completed" : "failed", error, toJson({ ...state, lastMessageSeq })],
  );
}

/** An offer stands only for the draft this turn leaves current. */
async function standingOffer(db: Db, task: TaskRow, offer: PublicationOffer | undefined) {
  const repository = offer && (await draftRepository(db, task.id, offer.revision));
  if (!repository) return;
  const { current, partial } = await versions(db, { id: task.id, repo_id: repository });
  const offered = { id: offer.revision, digest: offer.digest };
  return !partial && sameDraft(current, offered) ? offer : undefined;
}

/**
 * Pushes the repository whose draft it is, in which the chat is recorded from then on. `paused`:
 * the turn that pushes in the middle of its work, as its requester asked.
 */
async function submitOffer(db: Db, chat: TaskRow, offer: PublicationOffer, paused?: PausedTurn) {
  const repository = await draftRepository(db, chat.id, offer.revision);
  if (!repository) conflict();
  const task = await moveWork(db, chat, repository);
  const previous = (await latest(db, task, true))?.receipt;
  const first = !previous && parseState(task.state).pinnedProvider !== "git";
  await new Publications(db, task).submit(
    {
      action: "prepare",
      requestId: randomUUID(),
      revision: offer.revision,
      branch: previous?.branch ?? "agent-factory/" + randomUUID().slice(0, 12),
      message: offer.message,
      ...(first && { request: offer.request, ...(paused && { createRequest: true as const }) }),
    },
    // Their message asked for the push, so nothing is left to confirm.
    !!paused,
    paused,
  );
}

/**
 * The agent pushes what it has in the middle of its turn. The turn gives up its lease and goes
 * on with what came of the push once that ended. "newer": the requester wrote something the turn
 * has not read, which can change what they want.
 */
export async function publishWork(
  pool: pg.Pool,
  taskId: string,
  worker: string,
  {
    offer,
    saveDraft,
    ...paused
  }: Omit<PausedTurn, "turn"> & { offer: PublicationOffer; saveDraft?: string | undefined },
): Promise<"started" | "newer" | "lease" | { refused: string }> {
  return transaction(pool, async (db) => {
    const task = await working(db, taskId, worker);
    if (!task) return "lease";
    // The button asked for a push of what there was. From here on it is a turn like any other.
    const { publicationRevision: _, createRequest: __, ...state } = parseState(task.state);
    await db.query("UPDATE tasks SET state=$2 WHERE id=$1", [taskId, toJson(state)]);
    const unread = await db.query(
      "SELECT 1 FROM task_events WHERE task_id=$1 AND type='user.message' AND seq>$2 LIMIT 1",
      [taskId, paused.checkpoint.through],
    );
    if (unread.rowCount) return "newer";
    await db.query("SAVEPOINT push");
    try {
      if (saveDraft) await saveTurnDraft(db, task, saveDraft);
      await submitOffer(db, { ...task, state }, offer, { ...paused, turn: state.turn });
      return "started";
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      await db.query("ROLLBACK TO SAVEPOINT push");
      return { refused: error.message };
    }
  });
}

/**
 * Starts another turn for what arrived too late for this one. The row lock orders it against
 * postMessage, so a late message is never stranded.
 */
async function continueUnread(db: Db, taskId: string, through: number) {
  const choice = await flushQueue(db, taskId);
  const unread = await db.query(`SELECT 1 WHERE ${startsTurn("$1", "$2")}`, [taskId, through]);
  if (!unread.rowCount) return false;
  await requeue(db, taskId, choice);
  return true;
}

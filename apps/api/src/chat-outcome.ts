/** What becomes of a turn once the model has stopped: an answer, a wait, or more work elsewhere. */

import {
  AgentError,
  type ChatWorkspace,
  type ExecutionCheckpoint,
  type ModelUsage,
  type RefusedPush,
  type RepositoryRevision,
  type runConversation,
  type Task,
} from "@af/core";
import type { PgStore, ReviewRow } from "@af/db";
import type { ChatLease, ChatUpdate } from "./chat-lease";

export type Chat = Task & { privateReview?: ReviewRow | undefined; analystConnected?: boolean };

/** A turn, or the rest of one that goes on in the repository it chose. */
export interface Work {
  task: Chat;
  startedAt: number;
  usage?: ModelUsage;
  /** Where the turn stood when its work could not be pushed. */
  checkpoint?: ExecutionCheckpoint;
  push?: RefusedPush;
}

export type Answer = Omit<Extract<ChatUpdate, { kind: "complete" }>, "kind" | "through">;

export type Outcome =
  /** Still to be saved, which ends the turn. */
  | { kind: "answer"; answer: Answer }
  /** Goes on with this work on the same lease, with no new message. */
  | { kind: "again"; work: Work }
  /** Saved already: what the turn waits for, or the text that ended it without the model's answer. */
  | { kind: "recorded"; text?: string };

type Response = Awaited<ReturnType<typeof runConversation>>;

const refusedEdit = (ref: string, folder: string | undefined, now: string | null) =>
  (now
    ? `The branch ${ref}${folder ? " of " + folder : ""} has commits that this chat has not read, up to ${now.slice(0, 8)}, so nothing more can be pushed to it from here.`
    : `The branch ${ref}${folder ? " of " + folder : ""} is gone from the code host or could not be read.`) +
  " This edit was not made, and saved work is unchanged. " +
  (now ? "Start a new chat on that branch to go on." : "Check the branch, then try again.");

/** Acts on what a run of the model ended with. Only an answer is left to the caller to save. */
export async function settle(
  response: Response,
  {
    store,
    lease,
    task,
    workspace,
    from,
    through,
    selected,
    jiraProposals,
    requestReplies,
  }: {
    store: PgStore;
    lease: ChatLease;
    task: Chat;
    workspace: ChatWorkspace;
    from: Work;
    /** The last message the turn has read. */
    through: number;
    /** The chat in the repository that the run chose to work in. */
    selected: Chat | undefined;
  } & Pick<ExecutionCheckpoint, "jiraProposals" | "requestReplies">,
): Promise<Outcome> {
  const { usage, timing, citations, revision } = response;
  const { edited } = workspace;
  const { turn, receipts, checkpoint: before } = workspace.tools.execution;
  const progress = {
    jiraProposals,
    requestReplies,
    through,
    startedAt: before?.startedAt ?? from.startedAt,
    usage,
    timing,
    citations,
  };
  /**
   * Whether the branch keeps the chat from pushing. A first push starts a new one from the
   * pinned commit, so only on its own branch are commits it has not read in the way.
   */
  const blocked = async (
    repository: string | undefined,
    { ref, sha }: RepositoryRevision,
    headSha: string | null,
  ) => !headSha || (headSha !== sha && (await store.publishedBranch(task.id, repository)) === ref);

  if (response.publishing) {
    const { offer, toolCallId, place } = response.publishing;
    const { steps, steered, editAllowed } = response;
    const checkpoint = { steps, editAllowed, steered, place, ...progress };
    const repository = place?.repository ?? task.repoId!;
    const edits = edited.get(repository);
    const at = edits && (await workspace.draftHead(repository));
    const started =
      at && (await blocked(repository, at.revision, at.headSha))
        ? { refused: "The branch changed on the remote since this chat last pushed to it." }
        : await store.publishWork(task.id, lease.worker, {
            offer,
            toolCallId,
            checkpoint,
            saveDraft: edits?.id,
          });
    // The turn waits for its push without a worker, and goes on from here after it.
    if (started === "started") return { kind: "recorded" };
    if (started === "lease") return lease.lost();
    // Some messages need a turn of their own, so this one never gets to read them.
    const unread = started === "newer" && from.push?.refused === "newer";
    const refused = unread
      ? { reason: "The user wrote something more, which you answer next." }
      : started === "newer"
        ? started
        : { reason: started.refused };
    const push = { toolCallId, refused };
    return { kind: "again", work: { task, startedAt: from.startedAt, checkpoint, push } };
  }

  if (response.pending) {
    const { pending } = response;
    const { slug, headSha } = await workspace.executionHead(pending);
    const { revision, proposal, place } = pending;
    if (headSha && !(pending.edit && (await blocked(place?.repository, revision, headSha)))) {
      const { steps, steered, editAllowed = before?.editAllowed } = response;
      await lease.record({
        kind: "execute",
        request: pending,
        headSha,
        slug,
        checkpoint: { proposal, steps, editAllowed, steered, ...progress },
      });
      return { kind: "recorded" };
    }
    const saved = pending.draftRevision ?? null;
    await lease.record({ kind: "draft", phase: "conflict", headSha, revision: saved });
    const text = refusedEdit(revision.ref, place?.folder, headSha);
    const messages = [...response.messages, { role: "assistant", content: text }];
    await lease.record({ kind: "complete", through, text, revision, messages, timing, usage });
    return { kind: "recorded", text };
  }

  if (selected)
    return { kind: "again", work: { task: selected, startedAt: from.startedAt, usage } };

  const broken = receipts.some(
    (receipt) => receipt.turn === turn && receipt.edit && receipt.result.failure,
  );
  if (edited.size && (!revision || broken))
    throw new AgentError("no_result", "Incomplete edit", "incomplete_edit");
  for (const [repository, edits] of edited) {
    // Saved wherever the branch is by now: the work is done, and a push checks the branch.
    const { headSha } = await workspace.draftHead(repository);
    await lease.record({ kind: "draft", phase: "saving", headSha, revision: edits.id });
  }
  return {
    kind: "answer",
    answer: {
      ...response,
      ...(edited.size && { saveDrafts: [...edited.values()].map(({ id }) => id) }),
      ...(jiraProposals?.writes.length && { jiraProposals }),
      ...(requestReplies?.writes.length && { requestReplies }),
    },
  };
}

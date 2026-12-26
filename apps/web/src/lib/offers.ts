import {
  promptSuggestionSchema,
  proposalOfferSchema,
  publicationOfferSchema,
  type Draft,
  type EventDto,
  type ProposalOffer,
  type PublicationOffer,
  type TaskDetailDto,
} from "@af/core/api-contract";

/** What a chat's latest answer offers to do next. */
export interface ChatOffers {
  /** The answer, by the event it came with: putting an offer away holds for just that one. */
  answer?: number | undefined;
  /** What to ask next, for the empty chat box. */
  prompt?: string | undefined;
  /** To publish the saved draft. */
  publication?: PublicationOffer | undefined;
  /** To carry out what the agent proposed in it. */
  proposal?: ({ seq: number } & ProposalOffer) | undefined;
}

/** The agent's offer to publish, while it still describes the saved draft exactly. */
export function currentOffer({ current, partial }: Draft, offer: PublicationOffer | undefined) {
  const same = !partial && current?.id === offer?.revision && current?.digest === offer?.digest;
  return same ? offer : undefined;
}

/**
 * The offers stand only until the chat goes on. The answer's turn has to match, so a delayed
 * snapshot or a queued follow-up cannot revive an older one.
 */
export function chatOffers({
  task,
  events,
  transition,
  draft,
  queued,
}: {
  task: TaskDetailDto;
  events: readonly EventDto[];
  /** The last event that moved the task on. */
  transition: EventDto | undefined;
  /** What can be published, as it is now. */
  draft: Draft | undefined;
  /** Another message already waits. */
  queued: boolean;
}): ChatOffers {
  const answer = events.findLast((e) => e.type === "task.completed");
  if (!answer) return {};
  const { seq, payload } = answer;
  if (
    payload.turn !== task.turns ||
    queued ||
    task.workflow !== "conversation" ||
    task.setupEnvironment
  )
    return { answer: seq };
  const completed = task.status === "completed";
  // The final event can arrive before the task's own snapshot, which then still runs.
  const settled = transition === answer && task.status !== "failed" && task.status !== "cancelled";
  return {
    answer: seq,
    prompt: settled ? promptSuggestionSchema.safeParse(payload.promptSuggestion).data : undefined,
    publication:
      completed && draft?.publishable
        ? currentOffer(draft, publicationOfferSchema.safeParse(payload.publicationOffer).data)
        : undefined,
    // A sub-agent takes word only from the chat that started it.
    proposal: completed && !task.agent ? proposed(events, answer) : undefined,
  };
}

function proposed(events: readonly EventDto[], answer: EventDto) {
  const last = events.findLast((e) => e === answer || e.type === "user.message");
  if (last !== answer) return;
  const { data } = proposalOfferSchema.safeParse(answer.payload.proposalOffer);
  return data && { seq: answer.seq, ...data };
}

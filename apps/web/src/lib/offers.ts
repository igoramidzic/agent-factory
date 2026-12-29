import {
  promptSuggestionSchema,
  proposalOfferSchema,
  publicationOfferSchema,
  skillCommand,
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
  /** To publish the saved draft of one repository. */
  publication?: PublicationOffer | undefined;
  /** The draft it is about. */
  draft?: Draft | undefined;
  /** To carry out what the agent proposed in it. */
  proposal?: ProposalOffer | undefined;
  /** To connect the account that the request needs, and go on. */
  connection?: ConnectionOffer | undefined;
}

export interface ConnectionOffer {
  plugin: "gitlab";
  /** What is said for them once they are connected. */
  message: string;
  /** The chat's own repositories could not be opened, so it cannot go on without the account. */
  required: boolean;
}

const CONNECTED = "GitLab is connected now.";

/** Their own words choose a repository and allow an edit, so they are said again where they fit. */
function resumption(request: string | undefined) {
  // A skill only counts at the start of a message.
  if (request && skillCommand(request)) return request;
  const text = CONNECTED + "\n\n" + request;
  return request && text.length <= 20_000 ? text : CONNECTED + " Go ahead with my request.";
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
  drafts,
  queued,
}: {
  task: TaskDetailDto;
  events: readonly EventDto[];
  /** The last event that moved the task on. */
  transition: EventDto | undefined;
  /** What each of its repositories has to publish, as it is now. */
  drafts: readonly (Draft | undefined)[];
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
  const publication = publicationOfferSchema.safeParse(payload.publicationOffer).data;
  const draft = completed
    ? drafts.find((draft) => draft?.publishable && currentOffer(draft, publication))
    : undefined;
  return {
    answer: seq,
    prompt: settled ? promptSuggestionSchema.safeParse(payload.promptSuggestion).data : undefined,
    publication: draft && publication,
    draft,
    // A sub-agent takes word only from the chat that started it.
    ...(completed && !task.agent && unanswered(events, answer) && asked(answer, !!task.repo)),
  };
}

const unanswered = (events: readonly EventDto[], answer: EventDto) =>
  events.findLast((e) => e === answer || e.type === "user.message") === answer;

/** What the agent needs a word from the person for. */
function asked(
  answer: EventDto,
  /** The chat works in a repository. */
  works: boolean,
): Pick<ChatOffers, "proposal" | "connection"> {
  const { proposalOffer, connect, continueRequest, revision } = answer.payload;
  return {
    proposal: proposalOfferSchema.safeParse(proposalOffer).data,
    connection:
      connect === "gitlab"
        ? {
            plugin: connect,
            message: resumption(typeof continueRequest === "string" ? continueRequest : undefined),
            required: works && !revision,
          }
        : undefined,
  };
}

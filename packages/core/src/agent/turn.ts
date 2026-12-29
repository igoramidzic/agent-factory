import type { Plan, PublicationOffer } from "../api-contract";
import type { ExecutionRequest } from "../ports/execution";
import { AgentError, type ConversationOptions } from "./loop";
import { takesWork } from "./move";
import type { repositoryTools } from "./repository";
import { withReplies } from "./request-work";

/** What the calls of one run have set in motion so far. */
export interface Progress {
  /** The current step called several tools, so none that has to come alone may start. */
  batched: boolean;
  /** The user wrote something more while the turn ran. */
  steered: boolean;
  /** The command or edit that the run stops for. */
  pending?: ExecutionRequest;
  /** The repository that the run stops for, to go on there. */
  moved?: string;
  /** The push that the run stops for, to go on with what came of it. */
  publishing?: { offer: PublicationOffer; toolCallId: string };
  offer?: PublicationOffer;
  /** The account that the user is asked to connect. */
  connect?: "gitlab";
  /** The plan that the turn ends with. */
  plan?: Plan;
}

/**
 * What takes part in one turn of a chat, and what it may do. Tools and prompt both follow from
 * this, so the model hears of something exactly when it can use it.
 */
export function planTurn(
  input: ConversationOptions,
  repo: Awaited<ReturnType<typeof repositoryTools>>,
) {
  const { revision } = repo;
  const { drafts, execution } = input;
  const draft = drafts?.current;
  const setup = !!input.setupEnvironment;
  const prepare = !!input.publicationRevision;
  /** A message like any other. Setup, a review fix and a publication are about one thing only. */
  const ordinary = !setup && !prepare && input.reviewEvidence === undefined;
  /** Plan mode takes away whatever changes something, here and wherever else the chat reaches. */
  const planning = ordinary && !!input.planning && !input.parentAgent;
  const acts = !!revision && input.intent !== "ask" && !planning;
  const editable = acts && !!drafts?.editable;
  // What a sub-agent changed is published from the chat that started it.
  const publishable = drafts?.publishable !== false && !input.parentAgent;

  const failure = repo.failure && (`repository_${repo.failure}` as const);
  if (draft && !revision) throw new AgentError("no_result", "Repository unavailable.", failure);
  if (setup && (!revision || input.intent !== "ask" || draft))
    throw new AgentError("no_result", "Setup requires read-only repository access.");
  if (
    prepare &&
    (!editable || !publishable || drafts?.recovery || draft?.id !== input.publicationRevision)
  )
    throw new AgentError("no_result", "Publication draft unavailable.");
  if (
    !revision &&
    (input.repository
      ? input.intent || input.attachment
      : input.intent === "edit" || input.reviewEvidence)
  )
    throw new AgentError("no_result", "The selected repository is unavailable.", failure);

  /** Commands and edits of this turn that already ran. Each of them started the run again. */
  const calls = execution?.receipts.filter((r) => r.turn === execution.turn) ?? [];
  const contexts = input.contextRepositories ?? [];
  const moveTo = ordinary ? input.moveTo : undefined;
  const skillWriter = ordinary && !planning ? input.skillWriter : undefined;
  // Every turn that answers the user knows their memories. Only an ordinary one learns.
  const memories = setup || prepare ? undefined : input.memories;
  const works = revision || repo.tools.length || input.subagents || input.documents || skillWriter;
  return {
    input,
    repo,
    revision,
    draft,
    contexts,
    calls,
    setup,
    prepare,
    ordinary,
    planning,
    plan: ordinary ? input.plan : undefined,
    editing: editable && !prepare,
    execute: acts && !!execution?.enabled && !prepare,
    publishable,
    /**
     * Text may show as it is written. What another repository says is authorized once more when
     * the model is done, so an answer that can rest on it waits for that.
     */
    streams: ordinary && !contexts.length,
    /**
     * What the agent says between its tool calls may show, once access to the repositories it
     * read is checked again.
     */
    notes: ordinary && !!works && !!input.onNote,
    /**
     * The model can offer to publish the draft as it is, or write the text for it. It knows of
     * this before there is a draft, to plan with it.
     */
    offers: editable && publishable && !drafts?.recovery,
    moveTo,
    // An edit that failed or was left unfinished is settled where it was made.
    canMove:
      acts &&
      !!moveTo &&
      !drafts?.recovery &&
      contexts.some(takesWork) &&
      !calls.some((c) => c.edit && c.result.failure),
    analyst: ordinary && (!input.repository || revision) ? input.analyst : undefined,
    gitlab: ordinary ? input.gitlab : undefined,
    jira: ordinary ? input.jira : undefined,
    web: ordinary ? input.web : undefined,
    request:
      ordinary && input.request
        ? withReplies(planning ? { ...input.request, propose: undefined } : input.request)
        : undefined,
    proposals: ordinary && !planning && input.proposals?.list.length ? input.proposals : undefined,
    subagents: ordinary ? input.subagents : undefined,
    parentAgent: ordinary ? input.parentAgent : undefined,
    // To plan with what a document says, it only has to be read.
    documents:
      ordinary && (!planning || input.documents?.list.length) ? input.documents : undefined,
    // A list of steps needs something to do them with. In plan mode the plan is that list.
    checklist: ordinary && works && !planning ? input.checklist : undefined,
    memories:
      memories && memories !== "off" && (!ordinary || planning)
        ? { list: memories.list }
        : memories,
    projectInstructions: setup ? undefined : input.projectInstructions,
    skillWriter,
    // The app's own skills need their tools. Without them they are only a name.
    skill: setup || prepare || (input.skill?.builtIn && !skillWriter) ? undefined : input.skill,
    offeredSkills:
      ordinary && !skillWriter && input.offeredSkills?.skills.length
        ? input.offeredSkills
        : undefined,
  };
}
export type Turn = ReturnType<typeof planTurn>;

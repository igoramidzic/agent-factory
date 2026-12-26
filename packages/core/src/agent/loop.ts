/** The pipeline's agent contract. Keep SDK-specific types inside the Pi adapter. */
import type { answerSideChat } from "./pi/side-chat";
import type { answerReview } from "./pi/review";
import type { LanguageModel, ModelMessage } from "ai";
import type { z } from "zod";
import type {
  ChatIntent,
  ChatAttachment,
  ImplementationPlan,
  FileCitation,
  FileDiff,
  AgentContext,
  DiscoveryRepository,
  RepositoryRevision,
  RepositoryToolActivity,
} from "../api-contract";
import type { DraftContent } from "../pipeline/drafts";
import type {
  ExecutionReceipt,
  ExecutionCheckpoint,
  PushReceipt,
  RefusedPush,
} from "../ports/execution";
import type { RepositoryAccess, RepositoryDiscovery, RepositoryError } from "../ports/repository";
import type { AgentRole } from "../domain";
import type { JiraPlugin } from "../ports/jira";
import type { CodebaseAnalyst } from "../ports/analyst";
import type { WebFetch } from "./web";
import type { ParentAgent, SentMessage, Subagents } from "./subagents";
import type { Documents } from "./documents";
import type { ChecklistKeeper } from "./checklist";
import type { Memories } from "./memory";
import type { OpenProposals } from "./proposals";
import type { ChatRequest } from "./request-work";
import type { ActiveSkill, OfferedSkills } from "./skill";
import type { SkillWriter } from "./skill-writer";
import type { Effort } from "../ports/model";

export interface ToolOutput {
  content: string;
  isError?: boolean;
}

export interface AgentTool<Input = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<Input>;
  /** One line for the progress stream, e.g. the command or the path. */
  describe(input: Input): string;
  run(input: Input, signal?: AbortSignal): Promise<ToolOutput>;
}

/** The tool an agent calls to finish; its validated input is the run's result. */
export interface FinishTool<Result> {
  name: string;
  description: string;
  schema: z.ZodType<Result>;
}

export type AgentEvent =
  | { type: "message"; role: AgentRole; text: string }
  | { type: "tool"; role: AgentRole; tool: string; summary: string }
  /** A tool call ended. `output` is what the model was given back. */
  | {
      type: "tool_result";
      role: AgentRole;
      tool: string;
      durationMs: number;
      isError: boolean;
      output: string;
    };

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface RunAgentOptions<Result> {
  role: AgentRole;
  model: LanguageModel;
  system: string;
  prompt: string;
  /**
   * An earlier conversation of the same agent (the `messages` of a previous run).
   * The run continues it: `prompt` becomes the next user message, so the agent
   * keeps everything it learned before.
   */
  history?: readonly ModelMessage[];
  tools: AgentTool[];
  finish: FinishTool<Result>;
  maxTurns: number;
  effort?: Effort;
  maxOutputTokens?: number;
  contextBudget?: number;
  onContext?: (context: AgentContext) => void | Promise<void>;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  signal?: AbortSignal;
  /** Messages for the agent while it runs; see AgentInbox. */
  inbox?: AgentInbox;
  /**
   * Called after each step whose tool calls all have their results, with the whole
   * conversation so far: closed, so a later run could continue it as `history`.
   * For saving progress; a failure here is ignored.
   */
  onProgress?: (messages: ModelMessage[]) => void | Promise<void>;
}

export interface AgentRun<Result> {
  result: Result;
  /** Model calls made. */
  turns: number;
  usage: ModelUsage;
  /** The model that served the last turn. */
  model: string;
  /** The whole conversation, closed so that a later run can continue it. */
  messages: ModelMessage[];
  timing: AgentTiming;
}

/** Where a run's wall-clock time went: waiting for the model, or for its tools. */
export interface AgentTiming {
  totalMs: number;
  /** Time inside tool calls (commands in the sandbox, file reads and writes). */
  toolMs: number;
  /** The rest: model calls, from request to the last streamed token. */
  modelMs: number;
  toolCalls: number;
}

/** Fixed codes: safe to log and to show, unlike a provider's message. */
export type AgentDiagnostic =
  | "unexpected_tool_call"
  | "model_request_failed"
  | "incomplete_answer"
  /** The step used all its output tokens, thinking included, before it was done. */
  | "output_limit"
  | "malformed_tool_call"
  | "context_limit"
  | "timeout"
  | "incomplete_edit"
  | "branch_changed"
  | `repository_${RepositoryError["code"]}`;

/** What the requester reads when a chat turn fails. */
export function turnFailureMessage(code?: string): string {
  if (code === "repository_unreachable")
    return "The code host did not respond, so the repository could not be read. Please try again in a moment.";
  if (code?.startsWith("repository_"))
    return "The repository could not be read. Check your access, then try again.";
  switch (code) {
    case "output_limit":
      return "The model’s reply was cut off at its output limit. Try again, or ask for a smaller change.";
    case "malformed_tool_call":
      return "The model sent an action that could not be read. Please try again.";
    case "model_request_failed":
      return "The request to the model failed. Please try again.";
    case "context_limit":
      return "This chat is too long for the model. Start a new chat to continue.";
    case "timeout":
      return "The reply took too long and was stopped. Try again, or ask for a smaller change.";
    case "max_turns":
      return "The reply needed too many steps. Ask for a smaller part of the work.";
    case "refusal":
      return "The model declined to answer.";
    case "branch_changed":
      return "The branch moved while the reply was being written. Review Changes before trying again.";
    default:
      return "Could not finish the answer. Please try again.";
  }
}

export class AgentError extends Error {
  constructor(
    readonly reason: "refusal" | "max_turns" | "no_result" | "aborted",
    message: string,
    readonly diagnostic?: AgentDiagnostic,
    /** The provider's own word for how the step ended, where it gave one. */
    readonly finishReason?: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}

/** Opens the message that follows a step whose output could not be used. */
export const STEP_DISCARDED = "Your last step was discarded:";

export const SUBMIT_REMINDER = "You have not submitted a result.";

/**
 * JSON Schema keywords that providers' strict tool modes reject. They are left out
 * of what the model sees; the full zod schema still validates every input, so the
 * bounds are enforced all the same.
 */
const STRICT_UNSUPPORTED = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "default",
]);

export function toStrictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toStrictSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (STRICT_UNSUPPORTED.has(key)) continue;
    // Property names are data, not keywords: keep every one of them.
    result[key] =
      key === "properties" && value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([name, sub]) => [name, toStrictSchema(sub)]),
          )
        : toStrictSchema(value);
  }
  return result;
}

/**
 * Messages from outside for an agent that is running. A message is added to the
 * conversation at the agent's next step: after its current model call and tool
 * calls, never in the middle of a tool. It lands as a user message, and the agent
 * carries on from there; if it was about to finish, it keeps going instead.
 */
export class AgentInbox {
  private waiting: { text: string; settle: (delivered: boolean) => void }[] = [];
  private closed = false;

  /**
   * Resolves true once the model has the message, or false when the run ended
   * before its next step (the message is then the caller's to handle).
   */
  send(text: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise((settle) => {
      this.waiting.push({ text, settle });
    });
  }

  /** True while a message waits for the agent's next step. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** Acknowledge delivery once the model responds. */
  takeMessages() {
    return this.waiting.splice(0).map(({ text, settle }) => ({ text: wrapMessage(text), settle }));
  }

  /** The run is over: whatever was not delivered is returned undelivered. */
  close(): void {
    this.closed = true;
    for (const entry of this.waiting) entry.settle(false);
    this.waiting = [];
  }
}

const STEER_PREFIX = "The requester sent this message while you were working:";

/** True for a message that reached the agent through its inbox. */
export function isInboxMessage(text: string): boolean {
  return text.startsWith(STEER_PREFIX);
}

function wrapMessage(text: string): string {
  return `${STEER_PREFIX}\n\n<message>\n${text}\n</message>\n\nTake it into account from here on. If it changes what you are doing, change course; if it asks a question, answer it in your summary when you submit.`;
}

export async function runAgent<Result>(
  options: RunAgentOptions<Result>,
): Promise<AgentRun<Result>> {
  // Load the runtime only in processes that execute model turns.
  const { run } = await import("./pi");
  return run(options);
}

export type ModelStepOptions = Pick<
  RunAgentOptions<unknown>,
  | "model"
  | "system"
  | "role"
  | "effort"
  | "maxOutputTokens"
  | "contextBudget"
  | "signal"
  | "onEvent"
  | "onContext"
> & {
  modelMs?: number[];
  /** Told the provider's own finish reason for each step. */
  onFinish?: (reason: string | undefined) => void;
};

/** Only advertise image input for an explicit, recognized model. */
export async function chatImageModels(models: string[]) {
  if (!models.length) return [];
  const { acceptsImages } = await import("./pi/context");
  return models.filter(acceptsImages);
}

/**
 * A turn stops at each command or edit and starts again with its result. This holds
 * the model's messages in between, so it need not read the same files again. It lives
 * in the process only: source excerpts and provider reasoning are never stored.
 */
export interface TurnMemory {
  /** The messages kept at the last stop, once. Absent after a restart or on another replica. */
  take(): ModelMessage[] | undefined;
  keep(messages: ModelMessage[]): void;
}

/** One process's turn memories. The oldest are dropped beyond `max` waiting turns. */
export function turnMemories(max = 64) {
  const waiting = new Map<string, { turn: number; messages: ModelMessage[] }>();
  return {
    of(taskId: string, turn: number): TurnMemory {
      return {
        take() {
          const kept = waiting.get(taskId);
          waiting.delete(taskId);
          return kept?.turn === turn ? kept.messages : undefined;
        },
        keep(messages) {
          waiting.delete(taskId);
          waiting.set(taskId, { turn, messages });
          for (const oldest of waiting.keys()) {
            if (waiting.size <= max) break;
            waiting.delete(oldest);
          }
        },
      };
    },
    forget(taskId: string) {
      waiting.delete(taskId);
    },
  };
}

export interface ConversationOptions {
  /** Display name of the primary repository for a read-only setup consultation. */
  setupEnvironment?: string;
  /** The requester's own words for every chat in its project. They never grant permission. */
  projectInstructions?: string;
  /** Instructions the requester called up by name. They never grant permission. */
  skill?: ActiveSkill;
  /** Others of theirs that the agent may use where they fit. */
  offeredSkills?: OfferedSkills;
  /** Drafts skills for the requester to save. Set while the chat works by the skill for that. */
  skillWriter?: SkillWriter;
  /** Repository assigned to this conversation in a grouped environment launch. */
  workingTarget?: string;
  reviewEvidence?: string;
  /** The open pull or merge request this chat was started for. */
  request?: ChatRequest;
  /** What the agent proposed in this chat and can do once the requester says so. */
  proposals?: OpenProposals;
  intent?: ChatIntent;
  implementationPlan?: ImplementationPlan;
  approvedPlanId?: string;
  publicationRevision?: string;
  attachment?: ChatAttachment;
  onContext?: (context: AgentContext) => Promise<void>;
  drafts?: {
    editable: boolean;
    /** False when this deployment cannot push for the repository's provider. */
    publishable?: boolean;
    recovery: boolean;
    current?: DraftContent;
    /** The main chat's draft that this sub-agent started from. */
    start?: DraftContent;
    diff: (turn: number | null) => Promise<FileDiff[]>;
  };
  execution?: {
    turn: number;
    enabled: boolean;
    receipts: ExecutionReceipt[];
    checkpoint?: ExecutionCheckpoint;
    /** The turn's own push, once it ended or was refused. */
    push?: PushReceipt | RefusedPush;
    /** Carries what the model read and said across the commands and edits of one turn. */
    memory?: TurnMemory;
  };
  repository?: RepositoryAccess;
  /** Catalog key already available through the primary tools. */
  primaryRepositoryName?: string;
  discovery?: RepositoryDiscovery;
  jira?: JiraPlugin | "disconnected";
  analyst?: CodebaseAnalyst | "disconnected";
  /** Reads public web pages. Absent: the chat has no web access. */
  web?: WebFetch;
  /** Keeps what the agent writes for the requester. Absent: this chat writes no documents. */
  documents?: Documents;
  /** Shows the requester the steps of longer work as it goes. Absent: this turn shows none. */
  checklist?: ChecklistKeeper;
  /** What earlier chats taught the agent about the requester. Off: they turned it off. */
  memories?: Memories | "off";
  /** Starts and messages sub-agents. Absent: this chat cannot have any. */
  subagents?: Subagents;
  /** Set on a sub-agent: its line back to the chat that started it. */
  parentAgent?: ParentAgent;
  /** What this chat's agent sent other agents so far, oldest first. The history has no tool calls. */
  sentMessages?: SentMessage[];
  /**
   * The requester's own words in this turn, when `prompt` also carries text from other
   * agents. Null: none of it is theirs, so nothing in it can ask for an edit or publication.
   * Absent: the prompt is theirs.
   */
  requesterText?: string | null;
  /**
   * Everything the requester typed since the chat was last published or stopped, oldest first,
   * as far as this turn has read. A request to publish stands until one of those happens.
   * Absent: only this turn's own words count.
   */
  standingMessages?: () => Promise<string[]>;
  /** The requester already asked for file changes when this sub-agent was started. */
  editGranted?: boolean;
  /** Untrusted display name for the selected repository, never a remote URL. */
  analystRepository?: string;
  canSelectTarget?: boolean;
  /** Attach the proposed target now. True ends this run so the caller can restart the turn there. */
  selectTarget?: (entry: DiscoveryRepository) => Promise<boolean>;
  /** The chat's other repositories, each pinned. Edits and commands target the working one. */
  contextRepositories?: {
    name: string;
    repository: RepositoryAccess;
    revision?: RepositoryRevision;
    /** Work can move there. */
    writable?: boolean;
    /** What the chat saved there. Its files are read with these changes. */
    draft?: DraftContent;
  }[];
  /**
   * The working repository, and how to move the work to another writable one. After "moved"
   * the caller restarts this turn there. Absent: the chat stays where it is.
   */
  working?: {
    name: string;
    moveTo: (name: string) => Promise<"moved" | "limit" | "unavailable">;
  };
  previous?: { revision: RepositoryRevision; citations: FileCitation[] };
  onActivity?: (activity: RepositoryToolActivity) => Promise<void>;
  onRevision?: (revision: RepositoryRevision) => Promise<void>;
  startedAt?: number;
  queueMs?: number;
  model: LanguageModel;
  effort?: Effort;
  contextBudget?: number;
  history: unknown;
  prompt: string;
  signal: AbortSignal;
  takeSteering?: () => Promise<string | undefined>;
  onText: (text: string) => Promise<void>;
  /** A sentence the model wrote before a group of tool calls, to show beside the work. */
  onNote?: (text: string) => Promise<void>;
  /**
   * The agent may push in the middle of the turn. The caller then starts it again with
   * `execution.push`. "asked": when the requester's own messages ask for it. "granted": they
   * chose the button to publish.
   */
  pushes?: "asked" | "granted" | undefined;
}

export async function runConversation(options: ConversationOptions) {
  const { answer } = await import("./pi/conversation");
  return answer(options);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runReview(...args: Parameters<typeof answerReview>) {
  const { answerReview } = await import("./pi/review");
  return answerReview(...args);
}

export async function runSideChat(...args: Parameters<typeof answerSideChat>) {
  const { answerSideChat } = await import("./pi/side-chat");
  return answerSideChat(...args);
}

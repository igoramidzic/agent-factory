/** What the app and its tools share with the agent loop. SDK-specific types stay in ./pi. */
import type { answerSideChat } from "./pi/side-chat";
import type { answerReview } from "./pi/review";
import type { LanguageModel, ModelMessage } from "ai";
import type { z } from "zod";
import type {
  ChatIntent,
  ChatAttachment,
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
import type { PublishedTo } from "../ports/workspace";
import type { GitLabPlugin } from "../ports/gitlab";
import type { JiraPlugin } from "../ports/jira";
import type { CodebaseAnalyst } from "../ports/analyst";
import type { CodebaseIndex } from "../ports/codebase-index";
import type { WebFetch } from "./web";
import type { ParentAgent, SentMessage, Subagents } from "./subagents";
import type { Documents } from "./documents";
import type { ChecklistKeeper } from "./checklist";
import type { StandingPlan } from "./plan";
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
export const errorOutput = (content: string) => ({ content, isError: true as const });

export interface AgentTool<Input = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<Input>;
  /**
   * The provider holds the model to the schema. It compiles all such schemas of a request into
   * one grammar and refuses the request when that is too large, so only the tools that change
   * something ask for it. Every call is checked against the schema here either way.
   */
  strict?: true;
  run(input: Input, toolCallId: string): Promise<ToolOutput>;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/** Fixed codes: safe to log and to show, unlike a provider's message. */
export type AgentDiagnostic =
  | "unexpected_tool_call"
  | "too_many_tool_calls"
  | "model_request_failed"
  | "incomplete_answer"
  /** The step used all its output tokens, thinking included, before it was done. */
  | "output_limit"
  | "malformed_tool_call"
  | "context_limit"
  | "timeout"
  | "incomplete_edit"
  | `repository_${RepositoryError["code"]}`;

/** What the requester reads when a chat turn fails. */
export function turnFailureMessage(code?: string): string {
  if (code === "repository_unreachable")
    return "The code host did not respond, so the repository could not be read. Please try again in a moment.";
  if (code === "repository_disconnected")
    return "GitLab is not connected, so the repository could not be read. Connect it in Settings > Plugins, then try again.";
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

/** What every request to a model needs, whichever feature sends it. */
export interface ModelStepOptions {
  model: LanguageModel;
  effort?: Effort;
  contextBudget?: number;
  signal?: AbortSignal;
  onContext?: (context: AgentContext) => void | Promise<void>;
  /** Gets how long each request took. */
  modelMs?: number[];
  /** Told the provider's own finish reason for each step. */
  onFinish?: (reason: string | undefined) => void;
}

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
  /** What was kept at the last stop, once. Absent after a restart or on another replica. */
  take(): KeptMessages | undefined;
  keep(kept: KeptMessages): void;
}

export interface KeptMessages {
  messages: ModelMessage[];
  /** Names the model that wrote them. The turn can go on with another. */
  model: string;
}

/** One process's turn memories. The oldest are dropped beyond `max` waiting turns. */
export function turnMemories(max = 64) {
  const waiting = new Map<string, { turn: number; kept: KeptMessages }>();
  return {
    of(taskId: string, turn: number): TurnMemory {
      return {
        take() {
          const last = waiting.get(taskId);
          waiting.delete(taskId);
          return last?.turn === turn ? last.kept : undefined;
        },
        keep(kept) {
          waiting.delete(taskId);
          waiting.set(taskId, { turn, kept });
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

/** What arrived while the turn runs. The rest of the turn uses the model and effort it brings. */
export interface Steering {
  text: string;
  model?: LanguageModel;
  effort?: Effort;
}

/** What a chat changed in a repository, and what it may do there. */
export interface PlaceDrafts {
  editable: boolean;
  /** False when the draft cannot be pushed from here, for `readOnly` or another reason. */
  publishable?: boolean;
  /** The requester cannot push to the repository. The work goes on, and stays in the chat. */
  readOnly?: boolean;
  recovery: boolean;
  /** Where the chat last published it, or the request it was started on. The next push goes there. */
  published?: PublishedTo | undefined;
  current?: DraftContent | undefined;
  /** The main chat's draft that this sub-agent started from. */
  start?: DraftContent | undefined;
  diff: (turn: number | null) => Promise<FileDiff[]>;
}
/** One of a chat's repositories, in its folder beside the others. */
export interface Place {
  id: string;
  /** What people call it, such as TEAM/app. */
  name: string;
  folder: string;
  repository: RepositoryAccess;
  drafts?: PlaceDrafts;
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
  reviewEvidence?: string;
  /** The open pull or merge request this chat was started for. */
  request?: ChatRequest;
  /** What the agent proposed in this chat and can do once the requester says so. */
  proposals?: OpenProposals;
  intent?: ChatIntent;
  /** Plan mode: whatever `intent` says, the turn changes nothing and ends with a plan. */
  planning?: boolean;
  /** The latest plan of this chat. */
  plan?: StandingPlan;
  publicationRevision?: string;
  attachment?: ChatAttachment;
  onContext?: (context: AgentContext) => Promise<void>;
  drafts?: PlaceDrafts;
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
  /** What the chat calls the repository it is recorded in, such as TEAM/app. */
  repositoryName?: string;
  /**
   * All repositories of a chat that has several, each pinned and in a folder of its own, that of
   * `repository` included. Absent: that one is all there is.
   */
  places?: Place[];
  discovery?: RepositoryDiscovery;
  /** What is known beforehand of the repositories that `discovery` can open. */
  codebaseIndex?: CodebaseIndex;
  /** Merge requests as the user's own account sees them. Disconnected: they can connect one. */
  gitlab?: GitLabPlugin | "disconnected" | undefined;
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
   * as far as this turn has read. A request to publish stands until one of those happens. With the
   * ID of a repository, what this turn already pushed to others does not count as one.
   * Absent: only this turn's own words count.
   */
  standingMessages?: (repository?: string) => Promise<string[]>;
  /** The requester asked for file changes when this sub-agent was started, or approved a plan. */
  editGranted?: boolean;
  /** Untrusted display names of the chat's repositories, never remote URLs. */
  analystRepositories?: string[];
  canSelectTarget?: boolean;
  /** Attach the proposed target now. True ends this run so the caller can restart the turn there. */
  selectTarget?: (entry: DiscoveryRepository) => Promise<boolean>;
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
  takeSteering?: () => Promise<Steering | undefined>;
  onText: (text: string) => Promise<void>;
  /** What the model said before a group of tool calls, to show beside the work. */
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

import type {
  RepositoryRevision,
  WorkspaceEnvironment,
  EnvironmentThread,
  WorkspaceRoute,
} from "./api-contract";

/**
 * Domain model shared by every package. Nothing here knows about HTTP, Postgres,
 * GitLab, Vertex AI or Docker: those live behind the ports in ./ports.
 */

/** Coarse lifecycle. Drives queueing: only `queued` tasks are claimable by a worker. */
export const TASK_STATUSES = [
  "queued",
  "running",
  "awaiting_input",
  "completed",
  "failed",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TERMINAL_STATUSES: readonly TaskStatus[] = ["completed", "failed", "cancelled"];

/** Where in the pipeline the task is. Drives resume after a wait or a worker crash. */
export const TASK_PHASES = ["resolve", "implement", "review", "publish", "done"] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];

export interface Tla {
  id: string;
  /** Three-letter key, upper case, unique. */
  key: string;
  name: string;
  description: string;
  /** Per-TLA overrides of factory defaults. */
  settings: TlaSettings;
}

export interface TlaSettings {
  scmProvider: string;
  maxReviewRounds?: number;
  authorModel?: string;
  reviewerModel?: string;
  sandboxImage?: string;
  /** Who may submit tasks against this TLA's repos. */
  submission: "members" | "any-user";
}

export interface Repo {
  id: string;
  tlaId: string;
  tlaKey: string;
  /** Short name used in conversation, unique within a TLA. */
  name: string;
  /** Provider-side identifier, e.g. `group/name` on GitLab. */
  slug: string;
  scmProvider: string;
  description: string;
  aliases: string[];
  defaultBranch?: string;
  /** Commands that prepare the workspace (dependency install). Overrides auto-detection. */
  setup?: string[];
  /** Lint/test commands. Overrides `.agent-factory.yml` and auto-detection. */
  verify?: string[];
  sandboxImage?: string;
  /** When true the factory never pushes to this repo: tasks end with a patch, not a PR. */
  readOnly: boolean;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  /** Login per SCM provider, used to request the requester as PR reviewer. */
  scmLogins: Record<string, string>;
}

/** The authenticated caller of the public API. */
export interface Principal {
  /** Opaque reference to this login's Analyst grant. Internal to chat admission. */
  analystSessionId?: string;
  gitlabSession?: true;
  userId: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
}

/** How hard a model thinks, from lightest to most thorough. */
export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

export const AUTOMATION_KINDS = ["comment", "conflict", "security"] as const;
export const TASK_SOURCES = ["manual", "automatic", "mcp"] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];
export type FollowUpSource = Exclude<TaskSource, "mcp">;
/** A repository a chat reads beside its working one, pinned on its own. Work can move to it. */
export interface ChatSource {
  id: string;
  tlaId: string;
  tla: string;
  repo: string;
  slug: string;
  revision: RepositoryRevision;
}

export interface TaskOptions {
  /** The initial turn only prepares the environment. Follow-ups use normal chat. */
  prepareEnvironment?: boolean;
  /** A read-only setup advisor for the original, pinned repository selection. */
  setupEnvironment?: boolean;
  /** Immutable links to the parallel per-repository conversations from one submission. */
  environmentThreads?: EnvironmentThread[];
  contextRepos?: ChatSource[];
  scopeVersion?: number;
  /** Absent on legacy, box-backed work. Set only by the conversation endpoint. */
  workflow?: "conversation";
  reviewOnly?: { project: number; iid: number };
  /** Pinned at creation for both roles. A chat follow-up can select another model. */
  model?: string;
  /** Thinking effort for both roles. Absent means the deployment default. */
  effort?: Effort;
  /** Jira ticket text must never select a target branch or existing MR. */
  jiraIssue?: string;
  /** Older tasks have no recorded source. Keep creation independent of later turns. */
  startSource?: TaskSource;
  /**
   * A sub-agent's standing permissions, fixed when its parent started it. The parent's
   * later messages run with these, whatever the requester did in the sub-agent's chat since.
   * `edits` records that the requester's own words asked for file changes.
   */
  delegation?: { intent: "ask" | "edit"; edits: boolean };
  /** The review itself is replaced when another suggestion starts a follow-up. */
  startTrigger?: (typeof AUTOMATION_KINDS)[number];
  followUpSource?: FollowUpSource;
  /** Legacy queued tasks only. New tasks store the selected repository ID. */
  tlaHint?: string;
  repoHint?: string;
  baseBranch?: string;
  maxReviewRounds?: number;
  /** Work on this existing pull request's branch instead of opening a new one. */
  pullRequest?: number;
  /** A suggestion applies to one turn and only the reviewed merge request. */
  review?: {
    turn: number;
    url: string;
    noteIds: number[];
    /**
     * Only this branch revision was checked. Scanner text is untrusted context.
     * One task can take on a conflict, a failed security check and the comments in
     * `noteIds` together: a conflict fix then carries the scanner's guidance too.
     */
    check?: { headSha: string; baseBranch: string } & (
      { kind: "conflict"; guidance?: string } | { kind: "security"; guidance: string }
    );
  };
}

/** A sub-agent is an ordinary chat with a parent. `name` is unique among its siblings. */
export interface TaskAgent {
  parentId: string;
  name: string;
  /** Counted from zero in the order its parent started them. Picks its icon. */
  ordinal: number;
}

export interface Task {
  id: string;
  /** The project it belongs to now. Its instructions are read from there for every turn. */
  projectId?: string;
  workspaceRoute?: WorkspaceRoute;
  /** What it was launched with, whatever its project has become since. */
  environment?: WorkspaceEnvironment;
  /** When its requester put it away. Archived tasks are left out of the lists. */
  archivedAt?: Date;
  /** Set on a sub-agent: the chat that started it, its handle there and its place in line. */
  agent?: TaskAgent;
  requesterId: string;
  tlaId: string | null;
  repoId: string | null;
  prompt: string;
  title: string;
  status: TaskStatus;
  phase: TaskPhase;
  options: TaskOptions;
  /** Pipeline checkpoint; see pipeline/state.ts. */
  state: unknown;
  result: TaskResult | null;
  error: string | null;
  cancelRequested: boolean;
  /** Idle checkout confirmed by its runner. */
  warmExpiresAt?: string;
  warmRunnerId?: string;
  warmExtensions?: number;
  attempts: number;
  createdAt: Date;
  queueMs?: number;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export type TaskResult =
  | {
      kind: "pull_request";
      url: string;
      number: number;
      branch: string;
      draft: boolean;
      reviewerRequested: string | null;
    }
  /** The change was pushed to a branch; the source-control adapter opens no pull requests. */
  | {
      kind: "branch";
      branch: string;
      commit: string;
      /** Where to open a merge or pull request for it, when the remote said. */
      url: string | null;
    }
  | { kind: "patch"; reason: string }
  | { kind: "no_changes"; reason: string };

// ---------------------------------------------------------------------------
// Human input
// ---------------------------------------------------------------------------

export const INPUT_KINDS = [
  "repo_confirmation",
  "pr_confirmation",
  "escalation",
  "clarification",
] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

export interface InputOption {
  id: string;
  label: string;
  description?: string;
}

/**
 * A question the task is blocked on. Deliberately generic (`question` + `options` +
 * free text) so a thin client such as a chat bot can render any kind without
 * knowing what it means.
 */
export interface InputRequest {
  id: string;
  taskId: string;
  kind: InputKind;
  question: string;
  options: InputOption[];
  /** Kind-specific structured detail (candidates, disputed findings). */
  details: unknown;
  status: "pending" | "answered" | "cancelled";
  answer: InputAnswer | null;
  createdAt: Date;
  answeredAt: Date | null;
}

export interface InputAnswer {
  /** One of the request's option ids. */
  choice?: string;
  /** Free-form text: a repo reference, or instructions for the author. */
  text?: string;
  /** Escalations only: a decision per disputed finding. */
  decisions?: FindingDecision[];
}

export interface DecisionPrompt {
  question: string;
  accept: string;
  fix: string;
}

// Only generated options pass through here. A requester's own notes stay verbatim.
const firstPerson = /\b(?:i|me|my|mine|myself|we|us|our|ours|ourselves)\b|\blet['’]s\b/i;

export function decisionOption(text: string, action: FindingDecision["decision"]): string {
  if (!firstPerson.test(text)) return text;
  // Prefer the stated reason over an agent's account of what it did.
  const reason = text.match(/^(.+?), so (?:I|we) (?:used|excluded|included|kept|chose)\b/i)?.[1];
  if (reason && !firstPerson.test(reason)) return reason + ".";
  const neutral = text
    .replace(/\b(?:I|we) (?:think|believe|recommend|suggest) that /gi, "")
    .replace(/^(?:I|we) (?:would|should|can) (?!not\b)/i, "")
    .replace(/^(?:I|we) used /i, "Use ")
    .replace(/^(?:I|we) excluded /i, "Exclude ")
    .replace(/^(?:I|we) included /i, "Include ")
    .replace(/^(?:I|we) kept /i, "Keep ");
  if (neutral && !firstPerson.test(neutral))
    return neutral.charAt(0).toUpperCase() + neutral.slice(1);
  // Preserve explicit polarity. Never guess it from a fix/accept decision.
  const answer = /^(yes|no)\b/i.exec(text)?.[1];
  if (answer) return answer;
  return action === "accept"
    ? "Publish without resolving this finding."
    : "Resolve this finding before publishing.";
}

/** Old escalations attached Yes/No to requiring an edit. Those labels do not
 * establish which side answers Yes to the actual product question. */
export function directDecisionPrompt(prompt: DecisionPrompt): DecisionPrompt {
  const wrapped = /^Should we require a change for [“"](.+)[”"]\?$/s.exec(prompt.question.trim());
  return {
    question: wrapped?.[1] ?? prompt.question,
    fix: decisionOption(wrapped ? prompt.fix.replace(/^Yes\.\s+/i, "") : prompt.fix, "fix"),
    accept: decisionOption(
      wrapped ? prompt.accept.replace(/^No\.\s+/i, "") : prompt.accept,
      "accept",
    ),
  };
}

/** Preserve the two positions even when neither is written as a yes/no answer. */
export function reviewDecisionPrompt(
  prompt: DecisionPrompt | null | undefined,
  title: string,
  evidence: string,
  response: string,
  check: boolean,
  suggestion?: string | null,
): DecisionPrompt {
  if (check)
    return {
      question: `Should the failing check “${title.replace(/^Check fails: /, "")}” pass before publishing?`,
      fix: "Yes, because the check passed before this change.",
      accept: "No, because the failure can be reviewed alongside the proposed change.",
    };
  if (prompt) return directDecisionPrompt(prompt);

  const reason = response.replace(/^(Disputes it|Says it is fixed): /, "").trim();
  const detail = evidence.split("\n\nLatest: ")[0]?.trim();
  return {
    question: title.trim(),
    fix: decisionOption(
      suggestion?.trim() || detail || `Resolve “${title}” before publishing.`,
      "fix",
    ),
    accept: decisionOption(
      reason && reason !== "No answer yet." ? reason : `Publish with “${title}” unresolved.`,
      "accept",
    ),
  };
}

export interface FindingDecision {
  findingId: string;
  /** `fix`: side with the reviewer. `accept`: side with the author. */
  decision: "fix" | "accept";
  note?: string;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export const EVENT_TYPES = [
  "task.created",
  "task.status",
  "task.log",
  "repo.resolved",
  "input.requested",
  "input.answered",
  /** A follow-up message from the requester; starts a new turn of the conversation. */
  "user.message",
  "message.queued",
  "message.edited",
  "message.removed",
  /** What a button under a draft said for the requester, on 2026-12-25 only. It is a message now. */
  "draft.confirmed",
  "step.started",
  "step.finished",
  "agent.message",
  "agent.tool",
  /** The steps the agent set out to take in this turn, and how far along it is. */
  "agent.checklist",
  "execution",
  "draft",
  "publication",
  "verify.result",
  "review.round",
  "pr.opened",
  /** A follow-up turn added a commit to the task's existing pull request. */
  "pr.updated",
  /** The change was pushed to a branch, on a remote where the factory opens no pull request. */
  "branch.pushed",
  "task.completed",
  "task.failed",
  "task.cancelled",
] as const;
export type TaskEventType = (typeof EVENT_TYPES)[number];

/** Append-only progress record. `seq` is a global, monotonically increasing cursor. */
export interface TaskEvent {
  seq: number;
  taskId: string;
  type: TaskEventType;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export const DEFAULT_CONTEXT_BUDGET = 400_000;
export type AgentRole = "author" | "reviewer";

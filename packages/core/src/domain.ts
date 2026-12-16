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
  userId: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
}

export interface TaskOptions {
  /** Legacy queued tasks only. New tasks store the selected repository ID. */
  tlaHint?: string;
  repoHint?: string;
  baseBranch?: string;
  maxReviewRounds?: number;
  /** Work on this existing pull request's branch instead of opening a new one. */
  pullRequest?: number;
}

export interface Task {
  id: string;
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
  attempts: number;
  createdAt: Date;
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

export const INPUT_KINDS = ["repo_confirmation", "pr_confirmation", "escalation"] as const;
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
  "step.started",
  "step.finished",
  "agent.message",
  "agent.tool",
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

export type AgentRole = "author" | "reviewer";

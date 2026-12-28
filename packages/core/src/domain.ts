import type { RepositoryRevision, WorkspaceEnvironment } from "./api-contract";

/**
 * Domain model shared by every package. Nothing here knows about HTTP, Postgres,
 * GitLab, Vertex AI or Docker: those live behind the ports in ./ports.
 */

/** Coarse lifecycle. Only `queued` tasks can be claimed. */
export const TASK_STATUSES = ["queued", "running", "completed", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TERMINAL_STATUSES: readonly TaskStatus[] = ["completed", "failed", "cancelled"];

/** Where in the pipeline a task from before chats was. Chats stay at the first. */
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
  authorModel?: string;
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
  sandboxImage?: string;
  /** When true the factory never pushes to this repo. */
  readOnly: boolean;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  /** Login per SCM provider. */
  scmLogins: Record<string, string>;
}

/** The authenticated caller of the public API. */
export interface Principal {
  /** Opaque reference to this login's Analyst grant. Internal to chat admission. */
  analystSessionId?: string;
  /** They signed in themselves, with GitLab or the company's provider. An API token does not say so. */
  signedIn?: true;
  userId: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
}

/** How hard a model thinks, from lightest to most thorough. */
export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * Older chats keep where they came from. `automatic`: the merge request automation there was
 * before chats. `mcp`: another agent, while those could connect.
 */
export const TASK_SOURCES = ["manual", "automatic", "mcp"] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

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
  /** A read-only setup advisor for the original, pinned repository selection. */
  setupEnvironment?: boolean;
  contextRepos?: ChatSource[];
  scopeVersion?: number;
  /** Absent on background tasks from before chats, which are kept to be read. */
  workflow?: "conversation";
  reviewOnly?: { project: number; iid: number };
  /** Pinned at creation. A follow-up can select another model. */
  model?: string;
  /** Thinking effort. Absent means the deployment default. */
  effort?: Effort;
  /** Absent on the oldest tasks. */
  startSource?: TaskSource;
  /**
   * A sub-agent's standing permissions, fixed when its parent started it. The parent's
   * later messages run with these, whatever the requester did in the sub-agent's chat since.
   * `edits` records that the requester's own words asked for file changes.
   */
  delegation?: { intent: "ask" | "edit"; edits: boolean };
  baseBranch?: string;
  /** Work on this existing pull request's branch instead of opening a new one. */
  pullRequest?: number;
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
  /** What it needs to continue; see pipeline/state.ts. */
  state: unknown;
  result: TaskResult | null;
  error: string | null;
  cancelRequested: boolean;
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
// Events
// ---------------------------------------------------------------------------

export type TaskEventType =
  | "task.created"
  | "task.status"
  | "task.log"
  | "repo.resolved"
  | "branch.switched"
  | "input.requested"
  | "input.answered"
  /** A follow-up message from the requester; starts a new turn of the conversation. */
  | "user.message"
  | "message.queued"
  | "message.edited"
  | "message.removed"
  /** What a button under a draft said for the requester, on 2026-12-25 only. It is a message now. */
  | "draft.confirmed"
  | "step.started"
  | "step.finished"
  | "agent.message"
  | "agent.tool"
  /** The steps the agent set out to take in this turn, and how far along it is. */
  | "agent.checklist"
  | "execution"
  | "draft"
  | "publication"
  | "verify.result"
  | "review.round"
  | "pr.opened"
  /** A follow-up turn added a commit to the task's existing pull request. */
  | "pr.updated"
  /** The change was pushed to a branch, on a remote where the factory opens no pull request. */
  | "branch.pushed"
  | "task.completed"
  | "task.failed"
  | "task.cancelled";

/** Append-only progress record. `seq` is a global, monotonically increasing cursor. */
export interface TaskEvent {
  seq: number;
  taskId: string;
  type: TaskEventType;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export const DEFAULT_CONTEXT_BUDGET = 400_000;

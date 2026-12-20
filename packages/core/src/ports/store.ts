import type {
  AutomationChange,
  AutomationKind,
  MessageTurn,
  QueuedMessageAction,
  ChatProject,
  WorkspaceEnvironment,
  WorkspaceRoute,
  EnvironmentThread,
  SaveEnvironmentRequest,
  RepositoryRevision,
  TokenUsage,
} from "../api-contract";
import type { PipelineState } from "../pipeline/state";
import type {
  AgentRole,
  ChatSource,
  Effort,
  InputAnswer,
  InputKind,
  InputOption,
  InputRequest,
  Repo,
  Task,
  TaskEvent,
  TaskEventType,
  TaskPhase,
  TaskResult,
  TaskStatus,
  Tla,
  User,
} from "../domain";

/** What the pipeline needs to persist. Implemented on PostgreSQL in @af/db. */
export interface TaskPatch {
  status?: TaskStatus;
  phase?: TaskPhase;
  tlaId?: string | null;
  repoId?: string | null;
  title?: string;
  state?: unknown;
  result?: TaskResult | null;
  error?: string | null;
}

/**
 * Whose conversation a transcript is. `author.partial` is the author's pass in
 * progress, saved as it goes so that a restarted worker can continue it.
 */
export type TranscriptKey = AgentRole | "author.partial";

export interface Checkpoint {
  baseSha: string;
  /** Output of `git diff --cached --binary <baseSha>`; empty when nothing changed. */
  patch: string;
}

export interface NewInputRequest {
  kind: InputKind;
  question: string;
  options: InputOption[];
  details: unknown;
}

export interface PipelineStore {
  getTask(taskId: string): Promise<Task | null>;
  updateTask(taskId: string, patch: TaskPatch): Promise<Task>;
  appendEvent(
    taskId: string,
    type: TaskEventType,
    payload: Record<string, unknown>,
  ): Promise<TaskEvent>;

  saveCheckpoint(taskId: string, checkpoint: Checkpoint): Promise<void>;
  loadCheckpoint(taskId: string): Promise<Checkpoint | null>;

  /** Creates the question and moves the task to `awaiting_input` atomically. */
  requestInput(taskId: string, request: NewInputRequest): Promise<InputRequest>;
  /** The most recent answered request of a kind, or null. */
  latestAnswer(
    taskId: string,
    kind: InputKind,
  ): Promise<(InputRequest & { answer: InputAnswer }) | null>;

  getRepo(repoId: string): Promise<Repo | null>;
  getTla(tlaId: string): Promise<Tla | null>;
  getUser(userId: string): Promise<User | null>;
  /** Repos in TLAs this user may submit tasks against. */
  listReposForUser(userId: string): Promise<Repo[]>;

  /** The requester's messages after the first (`user.message` events) with `seq > afterSeq`, oldest first. */
  listMessages(taskId: string, afterSeq: number): Promise<UserMessage[]>;
  /**
   * Called when a run has stopped: if the task is completed or failed and has
   * messages with `seq > afterSeq` (sent while it was still working, after the
   * pipeline last looked), put it back in the queue so they are not left unread.
   * Returns whether it was requeued.
   */
  requeueForMessages(taskId: string, afterSeq: number): Promise<boolean>;

  /**
   * An agent's conversation, kept so a later pass or a later turn continues it
   * instead of starting cold. Opaque to the store; null clears it.
   */
  saveTranscript(taskId: string, role: TranscriptKey, messages: unknown): Promise<void>;
  loadTranscript(taskId: string, role: TranscriptKey): Promise<unknown>;
}

export interface UserMessage {
  seq: number;
  text: string;
  /** True when it was sent while the task was still working: guidance for the current turn. */
  steer: boolean;
  createdAt: Date;
}

// ---------------------------------------------------------------------------
// The rest of the persistence surface, used by the API and the worker.
// ---------------------------------------------------------------------------

export interface NewTask {
  /** Applied only at insertion, independent of the request fingerprint. */
  defaultModel?: string;
  /** Atomically acknowledge an authorized demo comment with the new task. */
  jiraCommentId?: string;
  requestId?: string;
  maxActiveTasks?: number;
  /** Seed the checkpoint before the task becomes claimable. */
  state?: PipelineState;
  projectId?: string;
  workspaceRoute?: WorkspaceRoute;
  environment?: Pick<WorkspaceEnvironment, "id" | "version">;
  /** Additional writable targets in the pinned context, in request order. */
  editRepoIds?: string[];
  /** Absent for general chats and legacy tasks without repository selection. */
  repo?: Repo;
  requesterId: string;
  prompt: string;
  title: string;
  options: Task["options"];
}

/** The part of a task needed to match an open pull request to its conversation. */
export interface ReviewTask {
  id: string;
  repoId: string;
  number: number;
  /** Unknown until the worker has looked up a pull request specified by number. */
  url: string | null;
  status: TaskStatus;
  lastNoteId: number;
  /** The factory opened this pull request for this requester. */
  owned: boolean;
}

export interface StartReviewTaskInput {
  /** Applied only at insertion, independent of the request fingerprint. */
  defaultModel?: string;
  requesterId: string;
  repo: Repo;
  number: number;
  review: Omit<NonNullable<Task["options"]["review"]>, "turn">;
  prompt: string;
  title: string;
  /** A completed task to continue, or null to start a task on the existing pull request. */
  followUpId: string | null;
  trigger?: {
    project: string;
    kind: AutomationKind;
    revision: string;
    automatic: boolean;
    /** The other needs of the merge request that this one task takes on. */
    also?: { kind: AutomationKind; revision: string }[];
  };
  /** The person's choice for a new task. A continued task keeps its own. */
  model?: string;
  effort?: Effort;
  maxActiveTasks?: number;
}

export type DismissedSuggestion = {
  project: string;
  number: number;
} & (
  | { kind?: "comment" | undefined; noteId: number }
  | { kind: "conflict" | "security"; revision: string }
);

export interface ReviewTaskStore {
  automationKinds(userId: string, change?: AutomationChange): Promise<AutomationKind[]>;
  claimSuggestionChecks(
    localEmail?: string,
  ): Promise<{ userId: string; kinds: AutomationKind[]; isAdmin: boolean }[]>;
  /** The requester's conversations in these repositories, most recently updated first. */
  listReviewTasks(userId: string, repoIds: string[]): Promise<ReviewTask[]>;
  /** Check for active work and queue the new task or follow-up in one transaction. */
  startReviewTask(input: StartReviewTaskInput): Promise<Task>;
  /** Dismiss or undo just this note or check revision, leaving earlier dismissals in place. */
  setSuggestionDismissed(
    userId: string,
    input: DismissedSuggestion & { dismissed: boolean },
  ): Promise<void>;
  /** The requester's highest dismissed note id and individual check revisions per merge request. */
  dismissedSuggestions(
    userId: string,
    projects: string[],
    includeStarted?: boolean,
  ): Promise<DismissedSuggestion[]>;
}

/** A wakeup, or null when the listener has reconnected and changes may be missing. */
export type TaskNotice =
  | { id: string; activity?: boolean; deletedByOwner?: string; private?: boolean }
  | { reauthenticate: string }
  | null;

export interface TaskNames {
  requester: { displayName: string } | null;
  repo: (Pick<Repo, "name" | "slug" | "scmProvider"> & { readOnly?: boolean }) | null;
  tla: string | null;
}
export interface ListedTask extends Task {
  names: TaskNames;
  /** Full database precision for pagination across tasks created in the same millisecond. */
  createdAtExact: string;
}

export interface TaskListFilter {
  /** Defaults to this user's tasks. The caller authorizes shared views. */
  scope?: "mine" | "everyone" | "others";
  statuses?: TaskStatus[];
  /** Only archived tasks. Without it, only those that are not. */
  archived?: boolean;
  limit: number;
  /** Return tasks created strictly before this instant (keyset pagination). */
  before?: Date;
  after?: { createdAt: string; id: string };
}

export interface Heartbeat {
  /** False when the lease was lost; the worker must stop touching the task. */
  owned: boolean;
  cancelRequested: boolean;
}

/** The queue as something that starts workers needs to see it. */
export interface QueueSnapshot {
  /**
   * Tasks waiting for a worker, oldest first. `queuedAt` changes every time a task
   * goes back in the queue, so the same task queued twice can be told apart.
   */
  queued: {
    id: string;
    queuedAt: Date;
    workspaceRoute?: WorkspaceRoute;
    execution?: boolean;
    warm?: boolean;
    granted?: boolean;
    pending?: boolean;
    retry?: boolean;
  }[];
  /** How many tasks a worker holds right now. */
  running: number;
}

export class StoreError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "invalid" | "too_many_tasks",
    message: string,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

export interface TaskStore extends PipelineStore {
  environmentThreads(user: string, threads: EnvironmentThread[]): Promise<EnvironmentThread[]>;
  environments(user: string): Promise<WorkspaceEnvironment[]>;
  saveEnvironment(
    user: string,
    request: SaveEnvironmentRequest,
    repos: Repo[],
  ): Promise<WorkspaceEnvironment>;
  deleteEnvironment(user: string, id: string, version: number): Promise<void>;
  chatProjects(user: string): Promise<ChatProject[]>;
  saveChatProject(user: string, project: { id?: string; name: string }): Promise<ChatProject>;
  deleteChatProject(user: string, id: string): Promise<void>;
  setChatRepositories(
    user: string,
    id: string,
    version: number,
    primary: Repo,
    contextRepos: ChatSource[],
    revision?: RepositoryRevision,
  ): Promise<Task>;
  /** Inserts the task as `queued` in phase `resolve` and appends `task.created`. */
  createTask(input: NewTask): Promise<Task & { replayed?: boolean }>;
  /** Replace the provisional name while the first turn is queued or running. */
  finishOpeningTitle(taskId: string, provisional: string, title: string): Promise<void>;
  /** Null when the task does not exist or belongs to someone else. */
  getTaskForUser(taskId: string, userId: string): Promise<Task | null>;
  tokenUsage(userId: string, timeZone: string): Promise<TokenUsage>;
  /** Newest first. */
  listTasksForUser(userId: string, filter: TaskListFilter): Promise<ListedTask[]>;
  /** Current rows for a batch of wakeups. The caller filters viewers by requesterId. */
  listTasksById(ids: string[]): Promise<ListedTask[]>;
  /** Events with `seq > afterSeq`, oldest first. */
  listEvents(taskId: string, afterSeq: number, limit: number): Promise<TaskEvent[]>;
  getPendingInput(taskId: string): Promise<InputRequest | null>;
  /**
   * Atomically: mark the request answered, append `input.answered`, and move the
   * task from `awaiting_input` back to `queued`. Throws StoreError("conflict") when
   * the request is not pending.
   */
  answerInput(taskId: string, inputId: string, answer: InputAnswer): Promise<InputRequest>;
  /**
   * A message from the requester. On a task that has stopped (completed, failed or
   * cancelled), atomically: append `user.message`, clear the error and any cancel
   * request, and put the task back in the queue; the pipeline starts a new turn
   * from it. On a queued or running task: append `user.message` with `steer: true`
   * unless queue is true, which holds the message for the next turn.
   * Throws StoreError("conflict") while the task waits for an answer or is being
   * cancelled.
   */
  postMessage(
    taskId: string,
    text: string,
    requestId?: string,
    turn?: MessageTurn,
    scopeVersion?: number,
    queue?: boolean,
    origin?: { sideChatId: string },
  ): Promise<Task>;
  actOnQueuedMessage(taskId: string, input: QueuedMessageAction): Promise<Task>;
  /**
   * A queued or waiting task is cancelled on the spot (pending questions are
   * cancelled, `task.cancelled` appended). A running task gets `cancelRequested`
   * and wakes its worker to stop. Older no-change completions with unanswered
   * questions can also be cancelled. Other terminal tasks are unchanged.
   */
  requestCancel(taskId: string): Promise<Task>;
  /**
   * Put a stopped task away, or bring it back. Nothing kept for it changes. A task that is
   * still working is not archived (StoreError "conflict"): it would go on out of sight.
   */
  setArchived(taskId: string, archived: boolean): Promise<Task>;
  /**
   * Remove a task and everything kept for it: events, questions, transcripts and
   * its checkpoint. A running task is not removed (StoreError "conflict"): a worker
   * holds it and its sandbox, so it is cancelled first. Pull requests and branches
   * the task opened are left as they are.
   */
  deleteTask(taskId: string): Promise<void>;

  // Work queue: the tasks table is the queue.
  /** Claim the oldest `queued` task (FOR NO KEY UPDATE SKIP LOCKED), mark it `running`, take a lease. */
  claimNextTask(workerId: string, leaseMs: number, warm?: boolean): Promise<Task | null>;
  /** Only the dispatcher can allocate a running slot to an idle runner. */
  grantWarmTask(taskId: string, maxRunners?: number): Promise<boolean>;
  /** Reserve a slot before contacting the launcher. Only the winner gets a token. */
  reserveRunnerStart(
    taskId: string,
    maxRunners: number,
    holdMs: number,
    perUser?: number,
    workspaceRoutes?: WorkspaceRoute[],
  ): Promise<string | null>;
  /** Wait for arrival or back off after a failed start, only for this reservation. */
  finishRunnerStart(taskId: string, token: string, started: boolean, waitMs: number): Promise<void>;
  /** Extend only the current idle window, once per observed deadline. */
  extendWorkspace(taskId: string, expiresAt: string): Promise<Task>;
  /** Release only the selected idle window, never a later turn. */
  releaseWorkspace(taskId: string, expiresAt: string): Promise<Task>;
  trimWarmRunners(maxWarm: number, maxRunners: number): Promise<void>;
  /** Renew an idle reservation, release it (zero), or claim a granted follow-up. */
  pollWarmTask(
    taskId: string,
    workerId: string,
    leaseMs: number,
    remainingMs: number,
    workspaceReady?: boolean,
    runnerId?: string,
  ): Promise<"idle" | "claimed" | "gone">;
  heartbeat(taskId: string, workerId: string, leaseMs: number): Promise<Heartbeat>;
  /** Wait for cancellation of this lease. Returns false when the caller stops waiting. */
  waitForCancel(taskId: string, workerId: string, signal: AbortSignal): Promise<boolean>;
  /** Check the active lease. Only the sandbox sweeper includes idle reservations. */
  holdsLease(taskId: string, workerId: string, includeWarm?: boolean): Promise<boolean>;
  /** Drop the lease without changing status (the pipeline already set it). */
  releaseTask(taskId: string, workerId: string): Promise<void>;
  /**
   * Running tasks whose lease expired go back to `queued` with attempts + 1, or to
   * `failed` once attempts exceed `maxAttempts`. Returns how many were touched.
   */
  recoverExpired(maxAttempts: number): Promise<number>;
  /** At most `limit` queued tasks, and the number running. Claims nothing. */
  queueSnapshot(limit: number, workspaceRoutes?: WorkspaceRoute[]): Promise<QueueSnapshot>;

  /** Latest row activity for the given, already authorized tasks. */
  listTaskActivity(ids: string[]): Promise<TaskEvent[]>;

  // Notifications (LISTEN/NOTIFY on PostgreSQL).
  onTaskChange(listener: (notice: TaskNotice) => void): Promise<() => Promise<void>>;
  onEvent(
    listener: (notice: { taskId: string; seq: number }) => void,
  ): Promise<() => Promise<void>>;
  onTaskQueued(listener: () => void): Promise<() => Promise<void>>;
}

export interface CatalogTla extends Tla {
  repos: Repo[];
}

export interface McpToken {
  id: string;
  name: string;
  expiresAt: Date;
  lastUsedAt: Date | null;
}

export interface DirectoryStore {
  /** TLAs (with repos) this user may submit tasks against. Admins see all. */
  listCatalogForUser(userId: string): Promise<CatalogTla[]>;
  findUserByEmail(email: string): Promise<User | null>;
  upsertUser(input: {
    email: string;
    displayName: string;
    isAdmin: boolean;
    scmLogins: Record<string, string>;
  }): Promise<User>;
  completeOnboarding(userId: string): Promise<void>;
  /** Stores only a hash. `tokenHash` is the hex SHA-256 of the token. */
  createApiToken(input: {
    userId: string;
    name: string;
    tokenHash: string;
  }): Promise<{ id: string }>;
  createMcpToken(userId: string, name: string, tokenHash: string): Promise<McpToken>;
  listMcpTokens(userId: string): Promise<McpToken[]>;
  revokeMcpToken(userId: string, id: string): Promise<boolean>;
  /** Only live tokens of the requested kind can match. Records last use. */
  findUserByTokenHash(tokenHash: string, mcpOnly?: boolean): Promise<User | null>;
  revokeApiTokens(userId: string): Promise<number>;
  /** Revokes one token. False when there is no live token with that hash. */
  revokeApiToken(tokenHash: string): Promise<boolean>;
}

/** A person's account at a source-control provider, linked to a factory user. */
export interface ScmAccount {
  userId: string;
  provider: string;
  /** The provider's immutable account id. */
  subject: string;
  login: string;
  /** The person's provider tokens, encrypted by the API. Null once they stopped working. */
  credentials: string | null;
  reposSyncedAt: Date | null;
}

export interface WorkspaceRepo {
  name: string;
  slug: string;
  description: string;
  defaultBranch: string;
}

/**
 * Self-service accounts. A person who signs in gets a workspace of their own: a
 * TLA only they can use, holding the repositories they connected.
 */
export interface AccountStore {
  findScmAccount(provider: string, subject: string): Promise<ScmAccount | null>;
  getScmAccountForUser(userId: string, provider: string): Promise<ScmAccount | null>;
  /** Inserts or updates by (provider, subject). */
  saveScmAccount(input: {
    userId: string;
    provider: string;
    subject: string;
    login: string;
    credentials: string | null;
  }): Promise<ScmAccount>;
  getUser(userId: string): Promise<User | null>;
  /** A user whose catalog entry names this provider login. */
  findUserByScmLogin(provider: string, login: string): Promise<User | null>;
  /**
   * Makes the person's workspace hold exactly `repos`: new ones are added, the
   * rest deactivated (tasks keep referring to them). Records the sync time.
   */
  syncWorkspace(input: {
    userId: string;
    provider: string;
    key: string;
    name: string;
    /** Compute changes against the locked workspace to preserve concurrent selections. */
    repos: WorkspaceRepo[] | ((current: WorkspaceRepo[]) => WorkspaceRepo[]);
    /** Keep other repositories when adding a single project. */
    append?: boolean;
  }): Promise<void>;
  /** Active repos in the person's own workspace. */
  countWorkspaceRepos(userId: string): Promise<number>;
  /** Tasks that are queued, running or waiting for input. */
  countActiveTasks(userId: string): Promise<number>;
}

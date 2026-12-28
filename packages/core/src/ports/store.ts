import type {
  AgentMessage,
  AgentOrigin,
  ChatFile,
  MessageTurn,
  ChatUpload,
  QueuedMessageAction,
  ChatProject,
  Project,
  ProjectValues,
  RepositoryRevision,
  TokenUsage,
} from "../api-contract";
import type { PipelineState } from "../pipeline/state";
import type { RequestWork } from "../request-activity";
import type { ChatSource, Effort, Repo, Task, TaskEvent, TaskStatus, Tla, User } from "../domain";

/** The files a background task from before chats changed, as it last saved them. */
export interface Checkpoint {
  baseSha: string;
  /** Output of `git diff --cached --binary <baseSha>`; empty when nothing changed. */
  patch: string;
}

export interface UserMessage {
  seq: number;
  text: string;
  /** True when it was sent while the task was still working: guidance for the current turn. */
  steer: boolean;
  /** What the requester chose with it, for the turn that reads it and those after. */
  model?: string;
  effort?: Effort;
  /** Another agent wrote it, not the requester. It cannot authorize anything by itself. */
  from?: AgentOrigin;
  /** Set on a sub-agent's end-of-turn report. */
  report?: NonNullable<AgentMessage["report"]>;
  /** Set on what a sub-agent passed on without needing an answer. */
  note?: true;
  createdAt: Date;
}

/** A repository, and the branch to work from unless that is its default one. */
export type BranchedRepo = Repo & { baseBranch?: string };

export interface NewTask {
  /** Resolved once inside the submission transaction, after replay detection. */
  uploads?: { ids: string[]; images: boolean };
  /** Internal login binding for this chat turn, never part of the task projection. */
  analystSessionId?: string;
  /** Applied only at insertion, independent of the request fingerprint. */
  defaultModel?: string;
  /** Atomically acknowledge an authorized demo comment with the new task. */
  jiraCommentId?: string;
  requestId?: string;
  maxActiveTasks?: number;
  /** Set before the task can be claimed. */
  state?: PipelineState;
  projectId?: string;
  /** The project, for a client that also says which version of it the requester saw. */
  environment?: Pick<Project, "id" | "version">;
  /**
   * The first turn reads the commits of the chat's repositories, so that the chat can be shown
   * before the code host answers. `sources` are the repositories beside its own.
   */
  opening?: { sources: BranchedRepo[] };
  /** The suggestion this chat takes on. Creation fails when another chat already did. */
  suggestionId?: string;
  /** Absent for general chats. */
  repo?: Repo;
  requesterId: string;
  prompt: string;
  title: string;
  options: Task["options"];
}

/** An open pull or merge request that a chat works on, so that what it publishes is added there. */
export interface AdoptedRequest {
  /** The repository as its publications name it: see PublicationTransport.identity. */
  repository: string;
  target: string;
  targetHead: string;
  link: { number: number; url: string };
}

/** What a chat's first turn read from the code host before it began. */
export interface OpenedChat {
  repo: Repo;
  revision: RepositoryRevision;
  sources: ChatSource[];
  request?: { work: RequestWork; adopt: AdoptedRequest };
}

/** A wakeup, or null when the listener has reconnected and changes may be missing. */
export type TaskNotice =
  { id: string; activity?: boolean; deletedByOwner?: string } | { reauthenticate: string } | null;

export interface TaskNames {
  repo:
    (Pick<Repo, "name" | "slug" | "scmProvider" | "defaultBranch"> & { readOnly?: boolean }) | null;
  tla: string | null;
}
export interface ListedTask extends Task {
  names: TaskNames;
  /** Full database precision for pagination across tasks created in the same millisecond. */
  createdAtExact: string;
}

/** A chat that a search found. */
export interface ChatFound {
  task: ListedTask;
  /** The newest message with the text, unless the title has it. `seq` 0 started the chat. */
  message?: { seq: number; text: string };
}

export interface TaskListFilter {
  statuses?: TaskStatus[];
  /** Only archived tasks. Without it, only those that are not. */
  archived?: boolean;
  /** Text in the title, the first message, the repository's name or the ID. */
  search?: string;
  limit: number;
  /** Return tasks created strictly before this instant (keyset pagination). */
  before?: Date;
  after?: { createdAt: string; id: string };
}

export interface Heartbeat {
  /** False when the lease was lost: whoever held it must stop touching the task. */
  owned: boolean;
  cancelRequested: boolean;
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

/** Tasks, their history and their queue. Implemented on PostgreSQL in @af/db. */
export interface TaskStore {
  getTask(taskId: string): Promise<Task | null>;
  loadCheckpoint(taskId: string): Promise<Checkpoint | null>;

  getRepo(repoId: string): Promise<Repo | null>;
  getTla(tlaId: string): Promise<Tla | null>;
  getUser(userId: string): Promise<User | null>;
  /** Repos in TLAs this user may submit tasks against. */
  listReposForUser(userId: string): Promise<Repo[]>;

  /** The requester's messages after the first (`user.message` events) with `seq > afterSeq`, oldest first. */
  listMessages(taskId: string, afterSeq: number): Promise<UserMessage[]>;
  /** The chat's conversation as its next turn continues it, or null. Opaque to the store. */
  loadTranscript(taskId: string): Promise<unknown>;

  projects(user: string): Promise<Project[]>;
  project(user: string, id: string): Promise<Project | null>;
  /** `repos` are the ones the project names, in its order. */
  saveProject(user: string, project: ProjectValues, repos: Repo[]): Promise<Project>;
  deleteProject(user: string, id: string, version: number): Promise<void>;
  /** A project by name alone, for clients that knew it as a folder of chats. */
  chatProjects(user: string): Promise<ChatProject[]>;
  saveChatProject(user: string, project: { id?: string; name: string }): Promise<ChatProject>;
  deleteChatProject(user: string, id: string): Promise<void>;
  /** The repositories a chat changed or published something in, by ID. Each keeps its branch. */
  changedRepositories(taskId: string): Promise<string[]>;
  /** With a `revision` of the repository it works in, the chat moves to that branch. */
  setChatRepositories(
    user: string,
    id: string,
    version: number,
    primary: Repo,
    contextRepos: ChatSource[],
    revision?: RepositoryRevision,
    expectedTurn?: number,
  ): Promise<Task>;
  /** Inserts the task as `queued` in phase `resolve` and appends `task.created`. */
  createTask(input: NewTask): Promise<Task & { replayed?: boolean }>;
  /** Replace the provisional name during the first turn or after a chat's first answer. */
  finishOpeningTitle(taskId: string, provisional: string, title: string): Promise<void>;
  /** Null when the task does not exist or belongs to someone else. */
  getTaskForUser(taskId: string, userId: string): Promise<Task | null>;
  tokenUsage(userId: string, timeZone: string): Promise<TokenUsage>;
  /** Newest first. */
  listTasksForUser(userId: string, filter: TaskListFilter): Promise<ListedTask[]>;
  /**
   * Chats of this person with the text in the title, a message, an answer, the repository's name
   * or the ID, best matches first. Also archived ones and sub-agents.
   */
  searchChats(userId: string, search: string, limit: number): Promise<ChatFound[]>;
  /** Current rows for a batch of wakeups. The caller filters viewers by requesterId. */
  listTasksById(ids: string[]): Promise<ListedTask[]>;
  /** Events with `seq > afterSeq`, oldest first. */
  listEvents(taskId: string, afterSeq: number, limit: number): Promise<TaskEvent[]>;
  /** Private previews for one opening request or follow-up, separate from event replay. */
  messageFiles(taskId: string, seq: number): Promise<ChatFile[] | null>;
  uploadChatFile(userId: string, file: ChatFile): Promise<ChatUpload>;
  discardChatUpload(userId: string, id: string): Promise<void>;
  /**
   * A message from the requester. On a chat that has stopped (completed, failed or
   * cancelled), atomically: append `user.message`, clear the error and any cancel
   * request, and put it back in the queue for a new turn. On a queued or running
   * one: append `user.message` with `steer: true` unless queue is true, which holds
   * the message for the next turn. A model or effort sent with it applies from when the
   * message is read. Throws StoreError("conflict") while the chat is
   * being cancelled.
   */
  postMessage(
    taskId: string,
    text: string,
    requestId?: string,
    turn?: MessageTurn,
    scopeVersion?: number,
    queue?: boolean,
    origin?: { sideChatId: string },
    analystSessionId?: string,
    imageModels?: readonly string[],
  ): Promise<Task>;
  actOnQueuedMessage(
    taskId: string,
    input: QueuedMessageAction,
    analystSessionId?: string,
    imageModels?: readonly string[],
  ): Promise<Task>;
  /**
   * A queued or waiting task is cancelled on the spot. A running one gets
   * `cancelRequested`, which wakes whoever holds it. A stopped one is unchanged.
   */
  requestCancel(taskId: string): Promise<Task>;
  /**
   * Put a stopped task away, or bring it back. Nothing kept for it changes. A task that is
   * still working is not archived (StoreError "conflict"): it would go on out of sight.
   */
  setArchived(taskId: string, archived: boolean): Promise<Task>;
  /** The person's own name for a task, in any state. It keeps its place in the lists. */
  renameTask(taskId: string, title: string): Promise<Task>;
  /**
   * Remove a task and everything kept for it. A running task is not removed
   * (StoreError "conflict"): cancel it first. Pull requests and branches it opened
   * are left as they are.
   */
  deleteTask(taskId: string): Promise<void>;

  // Work queue: the tasks table is the queue.
  heartbeat(taskId: string, workerId: string, leaseMs: number): Promise<Heartbeat>;
  /** Wait for cancellation of this lease. Returns false when the caller stops waiting. */
  waitForCancel(taskId: string, workerId: string, signal: AbortSignal): Promise<boolean>;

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
  /** Only a sign-in with a provider marks a login as eligible for delegated access. */
  createApiToken(input: {
    userId: string;
    name: string;
    tokenHash: string;
    signedIn?: true;
  }): Promise<{ id: string }>;
  connectAnalyst(
    userId: string,
    tokenHash: string,
    analyst: { sealed: string; expiresAt: Date },
  ): Promise<boolean>;
  /** Only live tokens can match. Records last use. */
  findUserByTokenHash(
    tokenHash: string,
  ): Promise<(User & { signedIn?: true; analystSessionId?: string }) | null>;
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
}

export interface WorkspaceRepo {
  readOnly?: boolean;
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
  /**
   * Links the account to this person in place of any other they had at that provider. False,
   * with nothing changed: it is linked to someone else.
   */
  connectScmAccount(input: {
    userId: string;
    provider: string;
    subject: string;
    login: string;
    credentials: string;
  }): Promise<boolean>;
  /** Forgets the account and its credentials. */
  disconnectScmAccount(userId: string, provider: string): Promise<void>;
  /**
   * Forgets credentials that the provider refused. The account stays linked. Does nothing once
   * they are no longer the stored ones.
   */
  dropScmCredentials(input: { userId: string; provider: string; refused: string }): Promise<void>;
  /**
   * Replaces credentials that were renewed. False: they are no longer the stored ones,
   * because the person disconnected or connected again meanwhile.
   */
  renewScmCredentials(input: {
    userId: string;
    provider: string;
    previous: string;
    credentials: string;
  }): Promise<boolean>;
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
}

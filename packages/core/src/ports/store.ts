import type { AgentMessage, AgentOrigin, Project, RepositoryRevision } from "../api-contract";
import type { PipelineState } from "../pipeline/state";
import type { RequestWork } from "../request-activity";
import type { ChatSource, Effort, Repo, Task, TaskStatus, Tla, User } from "../domain";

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
  /** Those of `repoIds` that the person's own workspace holds as read-only. */
  readOnlyInWorkspace(
    userId: string,
    provider: string,
    repoIds: string[],
  ): Promise<{ id: string; slug: string }[]>;
  /** Lets chats change these. Only the person's own workspace: the catalog file has its own say. */
  allowEditsInWorkspace(userId: string, provider: string, repoIds: string[]): Promise<void>;
}

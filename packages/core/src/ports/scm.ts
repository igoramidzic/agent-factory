import type { PublicationTransport } from "./publication";
/**
 * Plain git publishes a branch. GitHub adds pull requests through the local
 * GitHub CLI. GitLab opens merge requests through its API.
 *
 * The write credential never leaves the adapter: branches are published from file
 * contents, by the adapter, so no sandbox ever holds a credential that can push.
 */

export interface RepoInfo {
  defaultBranch: string;
  isPrivate: boolean;
  description: string;
}

/** Short-lived, read-only access for a single clone. */
export interface CloneAccess {
  /** Pack containing just the pinned commit and its tree, with no credential, remote or history. */
  snapshot?: (sha: string, signal: AbortSignal) => Promise<Uint8Array>;
  url: string;
  /** Extra HTTP headers git must send, e.g. `Authorization`. Empty for public repos. */
  headers: Record<string, string>;
  /**
   * The repository as a git bundle holding every branch. When given, the sandbox
   * clones from these bytes and never contacts `url`: for remotes only the
   * adapter's own machine can reach or authenticate to.
   */
  bundle?: () => Promise<Uint8Array>;
}

export type FileChange =
  | {
      path: string;
      kind: "upsert";
      content: Uint8Array;
      /** Git file mode: regular, executable or symlink. */
      mode: "100644" | "100755" | "120000";
    }
  | { path: string; kind: "delete" };

export interface PublishBranchInput {
  /** The commit whose tree the changes are applied to. */
  baseSha: string;
  branch: string;
  message: string;
  changes: FileChange[];
  /**
   * Omitted: a new branch cut from `baseSha` (the commit's only parent). The branch
   * belongs to the factory, so publishing again moves it.
   *
   * Given: the commit is added to an existing branch. The first parent is the
   * branch head the work was built on; `baseSha` follows when the base branch was
   * merged in. The branch is then moved fast-forward only, so commits someone
   * else pushed in the meantime are never overwritten: the call fails instead.
   * Publishing the same tree with the same parents twice is not an error.
   */
  parents?: string[];
}

export interface OpenPullRequestInput {
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

export interface PullRequest {
  number: number;
  url: string;
  /** Login of the account the PR was opened as, when the provider reports it. */
  authorLogin: string | null;
}

export interface PullRequestInfo {
  number: number;
  url: string;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  /** False for a pull request from a fork: its branch cannot be updated from here. */
  sameRepo: boolean;
  authorLogin: string | null;
}

export interface ReviewerRequestResult {
  requested: string[];
  skipped: { login: string; reason: string }[];
}

/** One comment in a thread on a pull request. */
export interface ThreadNote {
  /** Grows with every new comment on the instance: newer comments have higher ids. */
  id: number;
  author: string;
  body: string;
  /** When it was written, where the provider says. */
  createdAt?: string;
  /** Written by the code host itself ("added 1 commit"), not by a person. */
  system: boolean;
}

export interface ReviewThread {
  id: string;
  /** Where on the diff it was started; null for a comment on the whole pull request. */
  position: { path: string; line: number } | null;
  resolvable: boolean;
  resolved: boolean;
  notes: ThreadNote[];
}

export interface PostedNote {
  threadId: string;
  noteId: number;
  /** A link straight to the comment. */
  url: string;
}

/**
 * Comment threads on a pull request, where the provider has them: a comment can
 * be started on a line of the diff, answered, and resolved.
 */
export interface PullRequestThreads {
  list(slug: string, prNumber: number): Promise<ReviewThread[]>;
  /**
   * Starts a thread. With `position`, on that line of the file as it is at
   * `headSha`; where the provider cannot place it there, the thread is started on
   * the pull request instead, and `positioned` is false.
   */
  start(
    slug: string,
    prNumber: number,
    input: { body: string; position?: { path: string; line: number; headSha: string } },
  ): Promise<PostedNote & { positioned: boolean }>;
  reply(slug: string, prNumber: number, threadId: string, body: string): Promise<PostedNote>;
  resolve(slug: string, prNumber: number, threadId: string): Promise<void>;
}

export interface ScmProvider {
  publication?(slug: string): PublicationTransport;
  readonly id: string;
  /** False when the adapter is configured read-only; publishing then ends in a patch. */
  readonly canWrite: boolean;
  /**
   * False for an adapter that can push a branch and nothing more. A task then ends
   * with the branch, and none of the pull request methods below are called.
   */
  readonly opensPullRequests: boolean;
  getRepo(slug: string): Promise<RepoInfo>;
  /** The branch's head commit, or null when the branch does not exist. */
  getBranchHead(slug: string, branch: string): Promise<string | null>;
  getCloneAccess(slug: string): Promise<CloneAccess>;
  /**
   * `reviewUrl`: where a person opens a pull or merge request for the branch, when
   * the remote offered one in answer to the push.
   */
  publishBranch(
    slug: string,
    input: PublishBranchInput,
  ): Promise<{ commitSha: string; reviewUrl?: string }>;
  /** Returns the open pull request for the same head and base if there already is one. */
  openPullRequest(slug: string, input: OpenPullRequestInput): Promise<PullRequest>;
  /** Null when there is no pull request with that number. */
  getPullRequest(slug: string, prNumber: number): Promise<PullRequestInfo | null>;
  /** Open pull requests, most recently updated first. */
  listOpenPullRequests(slug: string, limit: number): Promise<PullRequestInfo[]>;
  updatePullRequest(
    slug: string,
    prNumber: number,
    patch: { title?: string; body?: string },
  ): Promise<void>;
  commentOnPullRequest(slug: string, prNumber: number, body: string): Promise<void>;
  /** Comment threads; absent where the provider has only flat comments. */
  readonly threads?: PullRequestThreads;
  /** Never throws for an ineligible reviewer; reports it in `skipped`. */
  requestReviewers(
    slug: string,
    prNumber: number,
    logins: string[],
  ): Promise<ReviewerRequestResult>;
}

/** Resolves the adapter for a repo's `scmProvider`. */
export interface ScmRegistry {
  get(providerId: string): ScmProvider;
}

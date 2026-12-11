/**
 * Source-control port. Two adapters: GitHub (packages/scm-github), which opens
 * pull requests through the provider's API, and plain git (packages/scm-git),
 * which pushes a branch and stops there. GitLab's API offers what the GitHub
 * adapter uses (commits with actions, merge requests, reviewers).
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

export interface ScmProvider {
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

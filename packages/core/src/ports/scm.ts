/**
 * Source-control port. GitHub is the first adapter; GitLab's API offers the same
 * operations (Commits API with actions, merge requests, reviewers).
 *
 * The write credential never leaves the adapter: branches are published from file
 * contents through the provider's API, so no sandbox ever holds a token that can push.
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
  baseSha: string;
  branch: string;
  message: string;
  changes: FileChange[];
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

export interface ReviewerRequestResult {
  requested: string[];
  skipped: { login: string; reason: string }[];
}

export interface ScmProvider {
  readonly id: string;
  /** False when the adapter is configured read-only; publishing then ends in a patch. */
  readonly canWrite: boolean;
  getRepo(slug: string): Promise<RepoInfo>;
  getBranchHead(slug: string, branch: string): Promise<string>;
  getCloneAccess(slug: string): Promise<CloneAccess>;
  publishBranch(slug: string, input: PublishBranchInput): Promise<{ commitSha: string }>;
  openPullRequest(slug: string, input: OpenPullRequestInput): Promise<PullRequest>;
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

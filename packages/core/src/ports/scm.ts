import type { PublicationTransport } from "./publication";

/** A pull request, or a merge request on GitLab, as the host reports it. */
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

/**
 * A code host, or plain git. The credential never leaves the adapter: it hands out one commit to
 * read, and pushes commits it built from a saved draft, so no sandbox ever holds one.
 */
export interface ScmProvider {
  readonly id: string;
  /** False when the adapter is configured read-only. */
  readonly canWrite: boolean;
  /**
   * One commit and its files as a git pack, without history, a remote or a credential: all that a
   * sandbox gets of the repository.
   */
  snapshot(slug: string, sha: string, signal: AbortSignal): Promise<Uint8Array>;
  /** How a draft becomes a branch, and a request where the host has them. */
  publication(slug: string): PublicationTransport;
}

/** Resolves the adapter for a repo's `scmProvider`. */
export interface ScmRegistry {
  get(providerId: string): ScmProvider;
}

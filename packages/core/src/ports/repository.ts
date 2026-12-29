import type { Repo } from "../domain";
import {
  commitShaSchema,
  repositoryRefSchema,
  type ConversationTiming,
  type DiscoveryRepository,
  type RepositoryBranches,
  type RepositoryRevision,
} from "../api-contract";

/** No checkout, transport credentials, write methods or model-selected remote. */
export interface RepositorySnapshot {
  revision: RepositoryRevision;
  tree(directory: string, recursive: boolean): Promise<RepositoryTree>;
  /** Only called for an object listed as a regular file in this snapshot. */
  blob(id: string): Promise<Uint8Array>;
}

export interface RepositoryTree {
  entries: { path: string; mode: string; id: string; size?: number }[];
  truncated: boolean;
}

/** How many branches one look lists. A search finds the others. */
export const BRANCH_PAGE_SIZE = 50;
/** Whether a chat can start from it. Git allows names that no request here accepts. */
export const selectableBranch = (name: string) =>
  repositoryRefSchema.safeParse(name).success && !commitShaSchema.safeParse(name).success;

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_TREE_ENTRIES = 5000;

export type RepositoryMetrics = NonNullable<ConversationTiming["repository"]>;
export type ProviderRequest = <T>(read: () => Promise<T>) => Promise<T>;
export const directRead: ProviderRequest = (read) => read();

export interface RepositoryAccess {
  metrics?: RepositoryMetrics;
  /** Fresh provider lookup for this attempt, including on cache hits. With `deferred`, a
   * pinned commit may skip it until a read needs the provider. */
  open(options?: { deferred?: boolean }): Promise<RepositorySnapshot>;
  /** Metadata lookup only. Never changes the file snapshot. */
  resolve(ref: string): Promise<RepositoryRevision>;
  /** Whose names contain `search`. Absent where nobody picks one. */
  branches?(search?: string): Promise<RepositoryBranches>;
  /** Recheck the requester's current catalog permissions before each tool. */
  authorize(): Promise<void>;
}

/** A repository of a code host as an index knows it. Its ID stays when it is moved. */
export interface HostedRepository {
  provider: "github" | "gitlab";
  hostId: string;
  slug: string;
}

/** A private, per-turn directory. Reads use server-resolved results or persisted citations. */
export interface RepositoryDiscovery {
  search(
    query: string,
    offset: number,
  ): Promise<{
    repositories: DiscoveryRepository[];
    more: boolean;
    warning?: string;
  }>;
  /** Which of these the user may read now, in the same order. Throws when that is not known. */
  readable?(listed: readonly HostedRepository[]): Promise<(DiscoveryRepository | undefined)[]>;
  /** Resolve an authorized target for a user who opted into private work. */
  select?(entry: DiscoveryRepository): Promise<Repo | undefined>;
  /** Whether a chat can work in it. Absent: in those that the user can push to. */
  takes?(entry: DiscoveryRepository): boolean;
  access(repo: DiscoveryRepository, sha?: string): RepositoryAccess;
}
export const takesWork = (directory: RepositoryDiscovery, entry: DiscoveryRepository) =>
  directory.takes?.(entry) ?? !entry.readOnly;
export type DiscoverRepositories = (user: string, signal: AbortSignal) => RepositoryDiscovery;

/**
 * How much one stretch of model work may read before the reading tools are taken
 * away. A turn starts a new stretch after each command or edit it waits for.
 */
export const readLimits = {
  /** Tool calls, the opening reads included. */
  calls: 60,
  /** Listings and searches among them. */
  discoveries: 30,
  /** Characters of listing and search output. */
  discovery: 40_000,
  /** Characters of all output. */
  output: 160_000,
  /** Requests to the code host. */
  requests: 250,
} as const;

/** Only fixed, public errors can cross the repository boundary. */
export const readErrors = {
  unavailable: "Repository or revision unavailable. Check your access and the selected branch.",
  /** The person can put this right: see connectGitLabTool. */
  disconnected: "GitLab is not connected, so its repositories cannot be read.",
  unreachable: "The code host did not respond. Try again in a moment.",
  unsupported: "This service can only read a repository that is on the same machine.",
  missing: "File or directory not found at this revision.",
  blocked: "This path cannot be read in this chat.",
  size: "This file is binary, too large or contains sensitive data.",
  range: "The requested line range is outside the file.",
  discovery: "Discovery limit reached. Use read_file on a specific path.",
  limit: "Repository read limit reached. Narrow the request in a follow-up.",
};
export class RepositoryError extends Error {
  constructor(readonly code: keyof typeof readErrors) {
    super(readErrors[code]);
  }
}

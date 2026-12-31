import type { ConversationOptions } from "../agent/loop";
import type { FileDiff, Publication, RepositoryRevision } from "../api-contract";
import type { Repo, Task } from "../domain";
import type { DraftContent } from "../pipeline/drafts";
import type { ExecutionRequest } from "./execution";
import type { RepositoryAccess } from "./repository";

export type WorkspaceRepositories = (
  scope: Pick<Task, "requesterId" | "tlaId" | "repoId" | "state" | "options">,
  signal: AbortSignal,
) => RepositoryAccess;

/** The branch a chat pushes to, the one its request goes into, and that request. */
export type PublishedTo = Pick<Publication, "branch" | "target" | "link">;

/** What a chat has in one of its repositories. */
export interface RepositoryDraft {
  repo: Repo | null;
  draft?: DraftContent | undefined;
  /** The main chat's draft that a sub-agent started from. */
  start?: DraftContent | undefined;
  /** An earlier turn left edits there that nobody resumed or dropped yet. */
  recovery: boolean;
  /** The running turn has changed it. */
  attempt: boolean;
  /** What the chat last published of it. A sub-agent publishes nothing. */
  published?: PublishedTo | undefined;
  diff: (turn: number | null) => Promise<FileDiff[]>;
}

export interface WorkspaceDraft extends RepositoryDraft {
  /** The chat's other repositories, as far as it can still open them. */
  others: RepositoryDraft[];
}

/** The durable task ID identifies one workspace, including across leases. */
export interface ChatWorkspace {
  id: string;
  /** The one the chat is recorded in. */
  repo: Repo | null;
  /** All that this turn can open. */
  repos: Repo[];
  tools: Pick<ConversationOptions, "repository" | "places"> &
    Required<Pick<ConversationOptions, "drafts" | "execution">>;
  /** The drafts that this turn changed, by the ID of their repository. */
  edited: Map<string, DraftContent>;
  /** Check the same base and overlay used by the tools before queueing an operation. */
  executionHead(request: ExecutionRequest): Promise<{ slug: string; headSha: string | null }>;
  /** Check a repository again before the draft that the turn left in it is kept. */
  draftHead(repository: string): Promise<{ revision: RepositoryRevision; headSha: string | null }>;
}

export interface WorkspaceProvider {
  open(
    task: Task,
    context: Pick<ChatWorkspace["tools"]["execution"], "receipts" | "checkpoint">,
    signal: AbortSignal,
  ): Promise<ChatWorkspace>;
}

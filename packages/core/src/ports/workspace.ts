import { managedWorkspaceRoute, workspaceRouteSchema, type WorkspaceRoute } from "../api-contract";
import type { ConversationOptions } from "../agent/loop";
import type { FileDiff, RepositoryRevision } from "../api-contract";
import type { Repo, Task } from "../domain";
import type { DraftContent } from "../pipeline/drafts";
import type { ExecutionRequest } from "./execution";
import type { RepositoryAccess } from "./repository";

/** Only an absent route identifies a legacy request. Unknown or partial routes fail closed. */
export function supportsWorkspaceRoute(
  routes: WorkspaceRoute[] = [managedWorkspaceRoute],
  route: WorkspaceRoute = managedWorkspaceRoute,
) {
  return (
    workspaceRouteSchema.safeParse(route).success &&
    Array.isArray(routes) &&
    routes.some(
      (candidate) =>
        workspaceRouteSchema.safeParse(candidate).success &&
        candidate.target === route.target &&
        candidate.strategy === route.strategy,
    )
  );
}

export type WorkspaceRepositories = (
  scope: Pick<Task, "requesterId" | "tlaId" | "repoId" | "state" | "options">,
  signal: AbortSignal,
) => RepositoryAccess;

export interface WorkspaceDraft {
  repo: Repo | null;
  draft?: DraftContent;
  /** The main chat's draft that a sub-agent started from. */
  start?: DraftContent;
  recovery: boolean;
  attempt: boolean;
  diff: (turn: number | null) => Promise<FileDiff[]>;
  /** The chat's other repositories it can still open, with what it saved in each. */
  others: { id: string; readOnly: boolean; draft?: DraftContent }[];
}

/** The durable task ID identifies one workspace, including across runner leases. */
export interface ChatWorkspace {
  id: string;
  route: WorkspaceRoute;
  repo: Repo | null;
  attempt: boolean;
  tools: Pick<ConversationOptions, "repository" | "contextRepositories"> &
    Required<Pick<ConversationOptions, "drafts" | "execution">>;
  /** Check the same base and overlay used by the tools before queueing an operation. */
  executionHead(request: ExecutionRequest): Promise<string | null>;
  /** Check the revision again before promoting the captured draft. */
  draftHead(revision: RepositoryRevision): Promise<string | null>;
}

export interface WorkspaceProvider {
  open(
    task: Task,
    context: Pick<ChatWorkspace["tools"]["execution"], "receipts" | "checkpoint">,
    signal: AbortSignal,
  ): Promise<ChatWorkspace>;
}

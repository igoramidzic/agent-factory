import {
  isDevProcessCommand,
  supportsWorkspaceRoute,
  type BoxLimits,
  type ExecutionClaim,
  type PublicationClaim,
  type WorkClaim,
  type WorkspaceRoute,
} from "@af/core";

/** A runner may also claim public pipeline tasks. Never dispatch a private
 * operation for a different task, or reinterpret it as a public task. */
export function checkWorkClaim(work: WorkClaim, limits: BoxLimits) {
  const { execution, publication } = work;
  if (execution === undefined && publication === undefined) return;
  const taskId = execution?.taskId ?? publication?.action?.taskId;
  if (
    (limits.devProcessRepos &&
      (execution
        ? execution.revision.provider !== "gitlab" ||
          execution.repo.scmProvider !== "gitlab" ||
          (!execution.edit && !isDevProcessCommand(limits.devProcessRepos, execution))
        : publication?.action.base.provider !== "gitlab")) ||
    (limits.gitlabDraftsOnly &&
      (execution
        ? !execution.edit ||
          !execution.proposal ||
          execution.baseline ||
          execution.revision.provider !== "gitlab"
        : publication?.action.base.provider !== "gitlab")) ||
    !work.id ||
    work.id !== taskId ||
    (execution !== undefined && publication !== undefined) ||
    !supportsWorkspaceRoute(limits.workspaceRoutes, (execution ?? publication)?.workspaceRoute)
  )
    throw new Error("Incompatible workspace claim.");
}

/** The runner counterpart of the service's WorkspaceProvider. Both commands
 * and publication checks must use the route bound to the chat's task ID. */
export interface WorkspaceExecutor {
  route: WorkspaceRoute;
  run(claim: ExecutionClaim, signal: AbortSignal): Promise<void>;
  publish(claim: PublicationClaim, signal: AbortSignal): Promise<void>;
}

export function workspaceWorker(executors: WorkspaceExecutor[]) {
  function select(taskId: string, route?: WorkspaceRoute) {
    const executor = executors.find((p) => supportsWorkspaceRoute([p.route], route));
    if (!taskId || !executor) throw new Error("Workspace unavailable on this worker.");
    return executor;
  }
  return {
    workspaceRoutes: executors.map((p) => p.route),
    async run(claim: ExecutionClaim, signal: AbortSignal) {
      return select(claim.taskId, claim.workspaceRoute).run(claim, signal);
    },
    async publish(claim: PublicationClaim, signal: AbortSignal) {
      return select(claim.action.taskId, claim.workspaceRoute).publish(claim, signal);
    },
  };
}

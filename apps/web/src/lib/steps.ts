import type { TaskDto } from "@af/core/api-contract";

/** What each pipeline step is called on screen. */
export const STEP_LABEL: Record<string, string> = {
  inspect: "Inspecting files",
  answer: "Answering",
  "publication.preparing": "Checking the draft",
  "publication.queued": "Waiting to publish",
  "publication.pushing": "Pushing the commit",
  "publication.pushed": "Checking the branch",
  "publication.creating": "Opening the draft request",
  "publication.finishing": "Finishing publication",
  "publication.reconciling": "Checking the remote",
  "draft.requested": "Requesting edits",
  "draft.restoring": "Restoring draft",
  "draft.editing": "Editing files",
  "draft.capturing": "Checking changes",
  "draft.checkpoint": "Preparing answer",
  "draft.saving": "Saving draft",
  "draft.failed": "Edit interrupted",
  "draft.partial": "Partial work available",
  "draft.conflict": "Branch changed",
  "execution.requested": "Requesting a box",
  "execution.queued": "Waiting for a free box",
  "execution.provisioning": "Preparing a box",
  "execution.checkout": "Checking out the repository",
  "execution.setup": "Preparing dependencies",
  "execution.copying": "Copying workspace",
  "execution.reused": "Reusing prepared workspace",
  "execution.services": "Starting test services",
  "execution.running": "Running command",
  "execution.completed": "Reading results",
  "execution.failed": "Reading results",
  "execution.released": "Reading results",
  "execution.continuing": "Continuing answer",
  idle: "Idle",
  container: "Starting a box",
  resolve: "Checking the repository",
  workspace: "Setting up the sandbox",
  setup: "Installing dependencies",
  implement: "Writing the change",
  verify: "Running checks",
  review: "Reviewing",
  publish: "Opening the merge request",
};

/** Steps that get a task ready to work, before the author starts writing. */
export const SETUP_STEPS: ReadonlySet<string> = new Set([
  "container",
  "resolve",
  "workspace",
  "setup",
]);

/**
 * A queued task whose container is on its way: it is starting, not waiting.
 * `step`: the step in progress, from the task's events.
 */
export function isStarting(task: Pick<TaskDto, "status">, step: string | undefined): boolean {
  return task.status === "queued" && step === "container";
}

/** The one thing a queued or running task is doing now, in words. */
export function nowDoing(
  task: Pick<TaskDto, "status" | "workflow">,
  step: string | undefined,
): string {
  if (task.workflow === "conversation")
    return (
      ((step === "inspect" ||
        step?.startsWith("execution.") ||
        step?.startsWith("draft.") ||
        step?.startsWith("publication.")) &&
        STEP_LABEL[step]) ||
      (task.status === "queued" ? "Waiting to answer" : "Answering")
    );
  if (task.status === "queued") {
    return isStarting(task, step) ? STEP_LABEL.container! : "Waiting for a free box";
  }
  // Its container took the task and has not begun a step of its own yet.
  if (!step || step === "container") return "Starting";
  return STEP_LABEL[step] ?? step;
}

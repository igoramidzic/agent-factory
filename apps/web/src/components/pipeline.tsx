import type { TaskDto } from "@af/core/api-contract";
import { SETUP_STEPS } from "@/lib/steps";
import { cn } from "@/lib/utils";

const STAGES = [
  { key: "start", label: "Start" },
  { key: "setup", label: "Set up" },
  { key: "implement", label: "Implement" },
  { key: "review", label: "Review" },
  { key: "publish", label: "Publish" },
] as const;

type StageState = "done" | "current" | "failed" | "cancelled" | "todo";
type PipelineTask = Pick<TaskDto, "phase" | "status" | "startedAt">;

/**
 * Which stage the task is in. Start: waiting for a container and starting it, until
 * one takes the task. Set up: checking the repository, the sandbox, its dependencies.
 * `step`, from the task's events, tells set-up from writing within one phase.
 */
function currentStage(task: PipelineTask, step: string | undefined): number {
  switch (task.phase) {
    case "resolve":
      return task.startedAt === null ? 0 : 1;
    case "implement":
      return step !== undefined && SETUP_STEPS.has(step) ? 1 : 2;
    case "review":
      return 3;
    case "publish":
      return 4;
    case "done":
      return STAGES.length;
  }
}

function stageStates(task: PipelineTask, step: string | undefined): StageState[] {
  const at = currentStage(task, step);
  const { status } = task;
  return STAGES.map((_, index) => {
    if (index < at) return "done";
    if (index > at) return "todo";
    return status === "failed" || status === "cancelled" ? status : "current";
  });
}

/**
 * The stages every task goes through, as a segmented bar: filled for done,
 * tinted for the current one. Labels under it unless `compact`. `step`: the step
 * in progress, once the task's events are read.
 */
export function Pipeline({
  task,
  step,
  compact = false,
  className,
}: {
  task: PipelineTask;
  step?: string | undefined;
  compact?: boolean;
  className?: string;
}) {
  const states = stageStates(task, step);
  // A container on its way is progress too.
  const working = task.status === "running" || (task.status === "queued" && step === "container");
  const waiting = task.status === "awaiting_input";
  return (
    <ol
      aria-label="Pipeline"
      className={cn("grid grid-cols-5", compact ? "gap-0.5" : "gap-1", className)}
    >
      {STAGES.map((stage, index) => {
        const state = states[index]!;
        return (
          <li
            key={stage.key}
            aria-current={state === "current" ? "step" : undefined}
            className="grid min-w-0 gap-1.5"
          >
            <span
              className={cn(
                "h-1 overflow-hidden",
                state === "done" && "bg-foreground/70",
                state === "todo" && "bg-muted",
                state === "failed" && "bg-negative",
                state === "cancelled" && "bg-muted-foreground/50",
                state === "current" && (waiting ? "bg-warning/30" : "bg-info/25"),
              )}
            >
              {state === "current" && (
                <span
                  className={cn(
                    "block h-full w-1/3",
                    waiting ? "bg-warning" : "bg-info",
                    working && "animate-indeterminate",
                  )}
                />
              )}
            </span>
            <span
              className={cn(
                "truncate text-xs",
                compact && "sr-only",
                state === "todo" ? "text-muted-foreground" : "text-foreground",
                state === "current" && "font-medium",
              )}
            >
              {stage.label}
              {state === "done" && <span className="sr-only"> (done)</span>}
              {(state === "failed" || state === "cancelled") && (
                <span className="sr-only"> ({state})</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

import type { TaskDto } from "@af/core/api-contract";
import { cn } from "@/lib/utils";

const STAGES = [
  { phase: "resolve", label: "Resolve" },
  { phase: "implement", label: "Implement" },
  { phase: "review", label: "Review" },
  { phase: "publish", label: "Publish" },
] as const;

type StageState = "done" | "current" | "stopped" | "todo";

function stageStates(task: Pick<TaskDto, "phase" | "status">): StageState[] {
  const at =
    task.phase === "done" ? STAGES.length : STAGES.findIndex((s) => s.phase === task.phase);
  const stopped = task.status === "failed" || task.status === "cancelled";
  return STAGES.map((_, index) => {
    if (index < at) return "done";
    if (index > at) return "todo";
    return stopped ? "stopped" : "current";
  });
}

/**
 * The four stages every task goes through, as a segmented bar: filled for
 * done, tinted for the current one. Labels under it unless `compact`.
 */
export function Pipeline({
  task,
  compact = false,
  className,
}: {
  task: Pick<TaskDto, "phase" | "status">;
  compact?: boolean;
  className?: string;
}) {
  const states = stageStates(task);
  const working = task.status === "running";
  const waiting = task.status === "awaiting_input";
  return (
    <ol
      aria-label="Pipeline"
      className={cn("grid grid-cols-4", compact ? "gap-0.5" : "gap-1", className)}
    >
      {STAGES.map((stage, index) => {
        const state = states[index]!;
        return (
          <li
            key={stage.phase}
            aria-current={state === "current" ? "step" : undefined}
            className="grid min-w-0 gap-1.5"
          >
            <span
              className={cn(
                "h-1 overflow-hidden",
                state === "done" && "bg-foreground/70",
                state === "todo" && "bg-muted",
                state === "stopped" && "bg-negative",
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
              {state === "stopped" && <span className="sr-only"> (stopped)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

import type { TaskDto } from "@af/core/api-contract";
import { CheckIcon } from "lucide-react";
import { Fragment } from "react";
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

/** The four stages every task goes through, and where this one is. */
export function Pipeline({
  task,
  className,
}: {
  task: Pick<TaskDto, "phase" | "status">;
  className?: string;
}) {
  const states = stageStates(task);
  const working = task.status === "running";
  return (
    <ol className={cn("flex min-w-0 items-center gap-1", className)} aria-label="Pipeline">
      {STAGES.map((stage, index) => {
        const state = states[index]!;
        return (
          <Fragment key={stage.phase}>
            {index > 0 && (
              <li
                aria-hidden
                className={cn(
                  "h-px min-w-1 flex-1",
                  state === "todo" ? "bg-border" : "bg-foreground/40",
                )}
              />
            )}
            <li
              className="flex items-center gap-1"
              aria-current={state === "current" ? "step" : undefined}
            >
              <span
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full border text-[10px]",
                  state === "done" && "border-foreground/70 bg-foreground/70 text-background",
                  state === "current" && "border-sky-500",
                  state === "stopped" && "border-red-500",
                  state === "todo" && "border-border",
                )}
              >
                {state === "done" && <CheckIcon className="size-3" strokeWidth={3} />}
                {state === "current" && (
                  <span
                    className={cn("size-1.5 rounded-full bg-sky-500", working && "animate-pulse")}
                  />
                )}
                {state === "stopped" && <span className="size-1.5 rounded-full bg-red-500" />}
              </span>
              <span
                className={cn(
                  "text-xs",
                  state === "todo" ? "text-muted-foreground" : "text-foreground",
                  state === "current" && "font-medium",
                )}
              >
                {stage.label}
              </span>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

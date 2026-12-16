import type { TaskDto } from "@af/core/api-contract";
import {
  BanIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  CircleXIcon,
  LoaderCircleIcon,
} from "lucide-react";
import type { StageTiming } from "@/lib/activity";
import { formatDuration } from "@/lib/format";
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

/** The small, equal-width indicator on the task list. */
export function Pipeline({
  task,
  step,
  className,
}: {
  task: PipelineTask;
  step?: string | undefined;
  className?: string;
}) {
  const states = stageStates(task, step);
  // A container on its way is progress too.
  const working = task.status === "running" || (task.status === "queued" && step === "container");
  const waiting = task.status === "awaiting_input";
  return (
    <ol aria-label="Pipeline" className={cn("grid grid-cols-5 gap-0.5", className)}>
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
            <span className="sr-only">
              {stage.label}
              {state === "done" && <span className="sr-only"> (done)</span>}
              {(state === "failed" || state === "cancelled") && ` (${state})`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Each stage gets enough room for its label, then shares the rest by elapsed time. */
export function TimedPipeline({
  timing,
  status,
}: {
  timing: StageTiming;
  status: TaskDto["status"];
}) {
  const waiting = status === "awaiting_input";
  const stopped = status === "failed" || status === "cancelled";
  const started = Object.values(timing.durations).some((ms) => ms > 0);
  return (
    <ol aria-label="Pipeline" className="flex gap-1 sm:gap-1.5">
      {STAGES.map(({ key, label }) => {
        const ms = timing.durations[key];
        const here = key === timing.stage && status !== "completed";
        const current = here && !stopped;
        const done = !here && ms !== undefined;
        const Icon = done
          ? CircleCheckIcon
          : status === "cancelled"
            ? BanIcon
            : status === "failed"
              ? CircleXIcon
              : waiting
                ? CirclePauseIcon
                : LoaderCircleIcon;
        const duration = ms === undefined ? "" : formatDuration(ms);
        return (
          <li
            key={key}
            aria-current={current ? "step" : undefined}
            style={{ flexGrow: started ? (ms ?? 0) : 1 }}
            className="@container grid min-w-[2.875rem] basis-0 grid-cols-1 gap-1 motion-safe:transition-[flex-grow] motion-safe:duration-500 sm:min-w-24"
          >
            <span
              className={cn(
                "truncate text-[0.6875rem] sm:text-xs",
                here ? "font-medium" : "text-muted-foreground",
              )}
            >
              {key === "implement" ? (
                <>
                  <span className="sm:hidden">Code</span>
                  <span className="hidden sm:inline">{label}</span>
                </>
              ) : (
                label
              )}
              <span className="sr-only">
                {done
                  ? " (done)"
                  : here && stopped
                    ? ` (${status})`
                    : current
                      ? waiting
                        ? " (waiting)"
                        : " (current)"
                      : status === "completed"
                        ? " (skipped)"
                        : " (pending)"}
              </span>
            </span>
            <span
              title={duration || undefined}
              className={cn(
                "flex h-6 items-center justify-end gap-0.5 border px-0.5 font-mono text-[0.6875rem] tabular-nums sm:h-7 sm:gap-1.5 sm:px-2 sm:text-[0.8125rem]",
                !here && !done && "border-input bg-foreground/[0.04]",
                done && "border-input bg-card text-muted-foreground shadow-xs",
                current &&
                  (waiting
                    ? "border-warning/40 bg-warning/10 text-warning"
                    : "border-info/40 bg-info/10 text-info"),
                here && status === "failed" && "border-negative/40 bg-negative/10 text-negative",
                here &&
                  status === "cancelled" &&
                  "border-muted-foreground/40 bg-muted-foreground/10 text-muted-foreground",
              )}
            >
              {ms !== undefined && (
                <>
                  <span className="hidden @min-[5.5rem]:inline">{duration}</span>
                  <span className="@min-[5.5rem]:hidden">
                    {ms < 1000 ? "<1s" : duration.split(" ")[0]}
                  </span>
                </>
              )}
              {(here || done) && (
                <Icon
                  aria-hidden="true"
                  className={cn(
                    "size-3 shrink-0 sm:size-3.5",
                    done && "text-positive",
                    current && !waiting && "motion-safe:animate-spin",
                  )}
                />
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

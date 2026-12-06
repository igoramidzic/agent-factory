import type { TaskDto } from "@af/core/api-contract";
import { CpuIcon, GitBranchIcon, MemoryStickIcon, TimerIcon, WrenchIcon } from "lucide-react";
import { Link } from "react-router";
import { AgentRoster } from "@/components/agents";
import { Pipeline } from "@/components/pipeline";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useTaskEvents } from "@/hooks/use-task-events";
import { formatDuration, taskElapsedMs, taskTarget } from "@/lib/format";
import { cn } from "@/lib/utils";

const STEP_LABEL: Record<string, string> = {
  resolve: "Finding the repository",
  workspace: "Preparing the sandbox",
  implement: "Writing the change",
  verify: "Running the checks",
  review: "Reviewing the change",
  publish: "Publishing",
};

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** One task on the floor: where it is, which agent is on it and what that agent is doing. */
export function AgentCard({ task, now }: { task: TaskDto; now: number }) {
  const { activity, loading } = useTaskEvents(task.id);
  const working = task.status === "running";
  const elapsed = taskElapsedMs(task, now);
  const target = taskTarget(task);
  const round = activity.reviewRound;
  const sandbox = activity.sandbox;
  const memoryHigh = sandbox
    ? sandbox.oomKills > 0 || sandbox.memUsedMb / sandbox.memTotalMb >= 0.9
    : false;

  const headline =
    task.status === "queued"
      ? "Waiting for a worker"
      : task.status === "awaiting_input"
        ? "Waiting for your answer"
        : activity.step
          ? `${STEP_LABEL[activity.step] ?? activity.step}${
              activity.step === "review" && round?.round !== undefined
                ? ` (round ${round.round}${round.maxRounds !== undefined ? ` of ${round.maxRounds}` : ""})`
                : ""
            }`
          : "Starting";

  return (
    <Card
      className={cn(
        "relative gap-3 transition-shadow hover:shadow-md",
        task.status === "awaiting_input" && "border-amber-500/60",
      )}
    >
      <CardHeader className="gap-1.5">
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="line-clamp-2 text-sm leading-snug">
            <Link to={`/tasks/${task.id}`} className="after:absolute after:inset-0 hover:underline">
              {task.title}
            </Link>
          </CardTitle>
          <StatusBadge status={task.status} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <GitBranchIcon className="size-3.5" />
            {target ?? "repository not chosen yet"}
          </span>
          {elapsed !== null && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <TimerIcon className="size-3.5" />
              {formatDuration(elapsed)}
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Pipeline task={task} />
        <AgentRoster activity={activity} working={working} />
        <div className="rounded-md bg-muted/60 px-2.5 py-2">
          <p className="text-xs font-medium">{headline}</p>
          {loading ? (
            <Skeleton className="mt-1.5 h-4 w-3/4" />
          ) : activity.tool && working ? (
            <p
              className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
              title={activity.tool.summary}
            >
              <span className="text-foreground/80">{activity.tool.name}</span>{" "}
              {oneLine(activity.tool.summary)}
            </p>
          ) : activity.lastMessage ? (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
              {oneLine(activity.lastMessage.text)}
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">Nothing to report yet.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1">
            <WrenchIcon className="size-3" />
            {activity.toolCalls} tool calls
          </span>
          {task.reviewRounds > 0 && <span>{task.reviewRounds} review rounds</span>}
          {task.turns > 1 && <span>turn {task.turns}</span>}
          {sandbox && working && (
            <>
              {sandbox.cpuPercent !== undefined && (
                <span className="inline-flex items-center gap-1">
                  <CpuIcon className="size-3" />
                  {Math.round(sandbox.cpuPercent)}%
                </span>
              )}
              <span
                className={cn(
                  "inline-flex items-center gap-1",
                  memoryHigh && "font-medium text-red-600 dark:text-red-400",
                )}
              >
                <MemoryStickIcon className="size-3" />
                {(sandbox.memUsedMb / 1024).toFixed(1)}/{(sandbox.memTotalMb / 1024).toFixed(1)} GB
                {memoryHigh && " (high)"}
              </span>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

import type { TaskDto } from "@af/core/api-contract";
import { MemoryStickIcon } from "lucide-react";
import { Link } from "react-router";
import { Pipeline } from "@/components/pipeline";
import { StatusBadge } from "@/components/status-badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useTaskEvents } from "@/hooks/use-task-events";
import { formatDuration, taskElapsedMs, taskTarget } from "@/lib/format";
import { STEP_LABEL } from "@/lib/steps";
import { cn } from "@/lib/utils";

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** One task in progress: what it is, where it is, and the one thing happening now. */
export function AgentCard({ task, now }: { task: TaskDto; now: number }) {
  const { activity, loading } = useTaskEvents(task.id, { poll: true });
  const working = task.status === "running";
  const elapsed = taskElapsedMs(task, now);
  const target = taskTarget(task);
  const round = activity.reviewRound;
  const sandbox = activity.sandbox;
  const memoryHigh =
    working && sandbox
      ? sandbox.oomKills > 0 || sandbox.memUsedMb / sandbox.memTotalMb >= 0.9
      : false;

  const headline =
    task.status === "queued"
      ? "Waiting for a worker"
      : task.status === "awaiting_input"
        ? `Waiting for ${task.mine ? "your" : `${task.requester?.displayName ?? "someone"}'s`} answer`
        : activity.step
          ? `${STEP_LABEL[activity.step] ?? activity.step}${
              activity.step === "review" && round?.round !== undefined
                ? ` · round ${round.round}${round.maxRounds !== undefined ? `/${round.maxRounds}` : ""}`
                : ""
            }`
          : "Starting";

  const detail =
    working && activity.tool
      ? oneLine(`${activity.tool.name} ${activity.tool.summary}`)
      : undefined;

  return (
    <Card
      size="sm"
      className={cn(
        "relative gap-3 px-(--card-spacing) transition-colors hover:bg-muted/40",
        task.status === "awaiting_input" &&
          task.mine &&
          "bg-warning/10 shadow-[inset_3px_0_0_var(--warning)] ring-warning",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <StatusBadge status={task.status} />
        {elapsed !== null && (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {formatDuration(elapsed)}
          </span>
        )}
      </div>
      <div className="grid gap-0.5">
        <Link
          to={`/tasks/${task.id}`}
          className="line-clamp-2 text-sm leading-snug font-medium after:absolute after:inset-0"
        >
          {task.title}
        </Link>
        <p className="truncate text-xs text-muted-foreground">
          {!task.mine && `${task.requester?.displayName ?? "Someone"} · `}
          {target ?? "Finding repository…"}
        </p>
      </div>
      <Pipeline task={task} compact />
      <div className="grid gap-0.5 text-xs">
        <p className="flex items-center gap-2 font-medium">
          {headline}
          {memoryHigh && (
            <span className="inline-flex items-center gap-1 text-negative">
              <MemoryStickIcon className="size-3.5" /> Memory high
            </span>
          )}
        </p>
        {loading ? (
          <Skeleton className="h-4 w-2/3" />
        ) : detail ? (
          <p className="truncate font-mono text-muted-foreground" title={detail}>
            {detail}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

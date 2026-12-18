import type { TaskDto } from "@af/core/api-contract";
import { ChevronRightIcon, GitBranchIcon, GitPullRequestIcon, MemoryStickIcon } from "lucide-react";
import { Link } from "react-router";
import { Pipeline } from "@/components/pipeline";
import { RepositoryLink } from "@/components/repository-link";
import { TaskOrigin } from "@/components/task-origin";
import { TaskTitle } from "@/components/task-title";
import { StatusBadge } from "@/components/status-badge";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { summarize } from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import {
  isGitLabRequest,
  formatAge,
  formatElapsed,
  taskElapsedMs,
  taskRepoUrl,
  taskTarget,
} from "@/lib/format";
import { isStarting, nowDoing } from "@/lib/steps";
import { displayStatus, isActive } from "@/lib/task-list";
import { cn } from "@/lib/utils";

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function Result({ task }: { task: TaskDto }) {
  const result = task.result;
  if (result?.kind === "pull_request") {
    const gitlab = isGitLabRequest(result.url);
    const RequestIcon = gitlab ? GitlabIcon : GitPullRequestIcon;
    return (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        className="relative inline-flex min-w-0 items-center gap-1 font-medium hover:underline"
      >
        <RequestIcon className="size-3.5 shrink-0" />
        {gitlab ? "!" : "#"}
        {result.number}
        {result.draft && <span className="font-normal text-muted-foreground">draft</span>}
      </a>
    );
  }
  if (result?.kind === "branch") {
    const label = (
      <>
        {result.url && isGitLabRequest(result.url) ? (
          <GitlabIcon className="size-3.5 shrink-0" />
        ) : (
          <GitBranchIcon className="size-3.5 shrink-0" />
        )}
        <span className="max-w-36 truncate font-mono text-xs">{result.branch}</span>
      </>
    );
    return result.url ? (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        title="Open a merge request for this branch"
        className="relative inline-flex min-w-0 items-center gap-1 hover:underline"
      >
        {label}
      </a>
    ) : (
      <span className="relative inline-flex min-w-0 items-center gap-1">{label}</span>
    );
  }
  if (result?.kind === "patch") return <span className="text-muted-foreground">Patch</span>;
  if (result?.kind === "no_changes")
    return <span className="text-muted-foreground">No changes</span>;
  return null;
}

export function TaskRow({ task, now }: { task: TaskDto; now: number }) {
  return isActive(task) ? (
    <ActiveRow task={task} />
  ) : (
    <Row task={task} time={formatAge(task.finishedAt ?? task.updatedAt, now)} />
  );
}

function Row({
  task,
  time,
  starting,
  children,
}: {
  task: TaskDto;
  time: string;
  starting?: boolean;
  children?: React.ReactNode;
}) {
  const target = taskTarget(task);
  return (
    <li
      className={cn(
        "relative grid min-w-0 gap-2.5 px-4 py-3 transition-colors hover:bg-muted/50 has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring",
        task.mine &&
          displayStatus(task) === "awaiting_input" &&
          "bg-warning/5 shadow-[inset_3px_0_0_var(--warning)]",
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <Link
            to={`/tasks/${task.id}`}
            title={task.title}
            className="min-w-0 text-xs font-medium wrap-anywhere outline-none after:absolute after:inset-0 sm:text-sm"
          >
            <TaskTitle key={task.id} title={task.title} className="line-clamp-2 sm:line-clamp-1" />
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            {!task.mine && (
              <span className="truncate">{task.requester?.displayName ?? "Someone"}</span>
            )}
            {target && <RepositoryLink label={target} url={taskRepoUrl(task)} compact />}
            <Result task={task} />
            <TaskOrigin task={task} />
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
          <StatusBadge status={displayStatus(task)} mine={task.mine} starting={starting ?? false} />
          <span className="text-right text-xs text-muted-foreground tabular-nums sm:w-20">
            {time}
          </span>
        </div>
        {/* Match the suggestion dismiss button's footprint and keep the whole row clickable. */}
        <ChevronRightIcon
          aria-hidden="true"
          className="pointer-events-none size-7 shrink-0 p-1.5 text-muted-foreground"
        />
      </div>
      {children}
    </li>
  );
}

function ActiveRow({ task }: { task: TaskDto }) {
  const now = useNow();
  const activity = summarize(task.activity ?? []);
  const step = useTaskStep(task, activity.step);
  const working = task.status === "running";
  const elapsed = taskElapsedMs(task, now);
  const round = activity.reviewRound;
  const sandbox = activity.sandbox;
  const memoryHigh =
    working && sandbox
      ? sandbox.oomKills > 0 || sandbox.memUsedMb / sandbox.memTotalMb >= 0.9
      : false;

  const headline =
    task.status === "awaiting_input"
      ? `Waiting for ${task.mine ? "your" : `${task.requester?.displayName ?? "someone"}'s`} answer`
      : `${nowDoing(task, step)}${
          working && step === "review" && round?.round !== undefined
            ? ` · round ${round.round}${round.maxRounds !== undefined ? `/${round.maxRounds}` : ""}`
            : ""
        }`;

  const detail =
    working && activity.tool
      ? oneLine(`${activity.tool.name} ${activity.tool.summary}`)
      : undefined;

  return (
    <Row
      task={task}
      starting={isStarting(task, step)}
      time={elapsed === null ? formatAge(task.createdAt, now) : formatElapsed(elapsed)}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <Pipeline task={task} step={step} className="w-24 shrink-0" />
        <span className="min-w-0 truncate">{headline}</span>
        {memoryHigh && (
          <span className="inline-flex items-center gap-1 text-negative">
            <MemoryStickIcon className="size-3.5" /> Memory high
          </span>
        )}
        {detail && (
          <span
            className="min-w-24 flex-1 truncate font-mono text-[0.8125rem] text-muted-foreground"
            title={detail}
          >
            {detail}
          </span>
        )}
      </div>
    </Row>
  );
}

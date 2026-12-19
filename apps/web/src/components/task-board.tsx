import type { TaskDetailDto, TaskDto } from "@af/core/api-contract";
import { GitBranchIcon, GitPullRequestIcon, MemoryStickIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { GitlabIcon } from "@/components/gitlab-icon";
import { MarkdownPreview } from "@/components/markdown";
import { Pipeline } from "@/components/pipeline";
import { RepositoryLink } from "@/components/repository-link";
import { STATUS } from "@/components/status-badge";
import { TaskOrigin } from "@/components/task-origin";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { summarize } from "@/lib/activity";
import {
  formatAge,
  formatElapsed,
  isGitLabRequest,
  taskElapsedMs,
  taskRepoUrl,
  taskTarget,
} from "@/lib/format";
import { isNewResult, type SeenResults } from "@/lib/seen-results";
import { isStarting, nowDoing } from "@/lib/steps";
import { displayStatus } from "@/lib/task-list";
import { cn } from "@/lib/utils";

/** Where a task sits on the screen. The order here is the order down the page. */
export type TaskGroupId = "answer" | "working" | "results" | "earlier";

/**
 * Sorts tasks into what the person is asked, what is under way, what has finished since
 * they last looked, and the log of everything before. `seen` absent: someone else's
 * tasks, which have no news of their own.
 */
export function groupTasks(tasks: readonly TaskDto[], seen?: SeenResults) {
  const groups: Record<TaskGroupId, TaskDto[]> = {
    answer: [],
    working: [],
    results: [],
    earlier: [],
  };
  for (const task of tasks) {
    const status = displayStatus(task);
    if (status === "awaiting_input") groups.answer.push(task);
    else if (status === "running" || status === "queued") groups.working.push(task);
    else if (seen && isNewResult(task, seen)) groups.results.push(task);
    else groups.earlier.push(task);
  }
  // Whoever has waited longest is asked first.
  groups.answer.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  return groups;
}

/** A heading with how many rows are under it, and the rows. Absent when it has none. */
export function TaskSection({
  id,
  title,
  count,
  urgent = false,
  aside,
  children,
}: {
  id: string;
  title: string;
  count?: number | undefined;
  /** Something is waiting on the person. */
  urgent?: boolean;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid min-w-0 gap-2.5" aria-labelledby={id}>
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-2">
        <h2 id={id} className="flex min-w-0 items-baseline gap-2 text-sm font-medium">
          <span className="truncate">{title}</span>
          {count !== undefined && (
            <span
              className={cn(
                "text-xs font-normal tabular-nums",
                urgent ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {count}
            </span>
          )}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Result({ task, onOpen }: { task: TaskDto; onOpen?: (() => void) | undefined }) {
  const result = task.result;
  if (result?.kind === "pull_request") {
    const gitlab = isGitLabRequest(result.url);
    const RequestIcon = gitlab ? GitlabIcon : GitPullRequestIcon;
    return (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        title={gitlab ? "Open in GitLab" : "Open the pull request"}
        className="relative inline-flex min-w-0 items-center gap-1 font-medium text-foreground hover:underline"
        onClick={onOpen}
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
        className="relative inline-flex min-w-0 items-center gap-1 text-foreground hover:underline"
        onClick={onOpen}
      >
        {label}
      </a>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-1">{label}</span>
    );
  }
  if (result?.kind === "patch") return <span>Patch</span>;
  if (result?.kind === "no_changes") return <span>No changes</span>;
  return null;
}

/** The task's name, as the link the whole row answers to. */
function TitleLink({ task, className }: { task: TaskDto; className?: string }) {
  return (
    <Link
      to={`/tasks/${task.id}`}
      title={task.title}
      className={cn(
        "min-w-0 flex-1 wrap-anywhere outline-none after:absolute after:inset-0",
        className,
      )}
    >
      <TaskTitle key={task.id} title={task.title} className="line-clamp-2 sm:line-clamp-1" />
    </Link>
  );
}

/** Whose it is, for someone else's, and where it runs. */
function Where({ task }: { task: TaskDto }) {
  const target = taskTarget(task);
  return (
    <>
      {!task.mine && <span className="truncate">{task.requester?.displayName ?? "Someone"}</span>}
      {target && <RepositoryLink label={target} url={taskRepoUrl(task)} compact />}
    </>
  );
}

const ROW =
  "relative min-w-0 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset";
const META =
  "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 pl-6 text-xs text-muted-foreground";

/** The agent's question, where this browser has been told it. */
function question(task: TaskDto): string | undefined {
  const detail = task as Partial<TaskDetailDto>;
  return (
    detail.pendingInput?.question ??
    detail.clarificationQuestions?.[0]?.question ??
    task.unansweredQuestions
  );
}

/** A task stopped on a question: the loudest thing on the screen, since it never times out. */
function AnswerRow({ task, now }: { task: TaskDto; now: number }) {
  // The question itself: what follows it is the choices, which belong on the task.
  const asked = question(task)
    ?.split("\n")
    .find((line) => line.trim())
    ?.replace(/^\*\*(.*)\*\*$/, "$1");
  const Icon = STATUS.awaiting_input.icon;
  return (
    <li
      data-flip={task.id}
      data-flip-group="answer"
      data-flip-flash=""
      className={cn(
        ROW,
        "grid gap-x-4 gap-y-2 border-2 border-primary bg-primary/5 px-4 py-3 hover:bg-primary/10 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center",
      )}
    >
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 items-start gap-2">
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <TitleLink task={task} className="text-sm font-medium" />
        </div>
        {asked && (
          <p className="pl-6 text-xs">
            <MarkdownPreview text={asked} className="line-clamp-2 wrap-anywhere" />
          </p>
        )}
        <div className={META}>
          <Where task={task} />
          <span>asked {formatAge(task.updatedAt, now)}</span>
        </div>
      </div>
      {/* The row is the link. This says what pressing it is for. */}
      <Button asChild size="sm" className="max-sm:w-full">
        <span aria-hidden="true">Answer</span>
      </Button>
    </li>
  );
}

/** A task under way, or waiting for its turn: the stage it is in and what it is doing. */
function WorkingRow({ task }: { task: TaskDto }) {
  const now = useNow();
  const activity = summarize(task.activity ?? []);
  const step = useTaskStep(task, activity.step);
  const status = displayStatus(task);
  const waiting = status === "awaiting_input";
  const working = task.status === "running";
  const starting = isStarting(task, step);
  const elapsed = taskElapsedMs(task, now);
  const round = activity.reviewRound;
  const sandbox = activity.sandbox;
  const memoryHigh =
    working && sandbox
      ? sandbox.oomKills > 0 || sandbox.memUsedMb / sandbox.memTotalMb >= 0.9
      : false;
  const headline = waiting
    ? `Waiting for ${task.requester?.displayName ?? "someone"}’s answer`
    : task.status === "queued" && !starting
      ? "Waiting to start"
      : `${nowDoing(task, step)}${
          working && step === "review" && round?.round !== undefined && round.round > 1
            ? `, round ${round.round}`
            : ""
        }`;
  const doing =
    working && activity.tool
      ? `${activity.tool.name} ${activity.tool.summary}`.replace(/\s+/g, " ").trim()
      : undefined;
  const { icon: Icon } =
    STATUS[waiting ? "awaiting_input" : working || starting ? "running" : "queued"];
  const time = elapsed === null ? formatAge(task.createdAt, now) : formatElapsed(elapsed);
  return (
    <li
      data-flip={task.id}
      data-flip-group="working"
      className={cn(ROW, "grid gap-1 px-4 py-3 hover:bg-muted/50")}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0",
            waiting
              ? "text-primary"
              : working || starting
                ? "text-info motion-safe:animate-pulse"
                : "text-muted-foreground",
          )}
        />
        <TitleLink task={task} className="text-xs font-medium sm:text-sm" />
        <div className="flex shrink-0 items-center gap-3 text-xs max-sm:hidden">
          {/* The bar says where the task is. Its words are for hover and screen readers. */}
          {!waiting && task.workflow !== "conversation" && (
            <span title={headline}>
              <Pipeline task={task} step={step} className="w-20" />
            </span>
          )}
          <span className={cn(!waiting && task.workflow !== "conversation" && "sr-only")}>
            {headline}
          </span>
          <span className="w-16 text-right whitespace-nowrap text-muted-foreground tabular-nums">
            {time}
          </span>
        </div>
      </div>
      <div className={META}>
        <span className="text-foreground sm:hidden">
          {headline} · <span className="tabular-nums">{time}</span>
        </span>
        <Where task={task} />
        <TaskOrigin task={task} />
        {memoryHigh && (
          <span className="inline-flex items-center gap-1 text-negative">
            <MemoryStickIcon className="size-3.5" /> Memory high
          </span>
        )}
        {doing && (
          <span className="min-w-24 flex-1 truncate font-mono text-[0.8125rem]" title={doing}>
            {doing}
          </span>
        )}
      </div>
    </li>
  );
}

/** A task that has finished since the person last looked: what came of it. */
function ResultRow({
  task,
  now,
  onSeen,
}: {
  task: TaskDto;
  now: number;
  onSeen: (task: TaskDto) => void;
}) {
  const failed = task.status === "failed";
  const { icon: Icon } = STATUS[failed ? "failed" : "completed"];
  const error = failed ? task.error?.split("\n")[0] : undefined;
  const outcome = failed ? (
    <span className="font-medium text-negative">Failed</span>
  ) : (
    <Result task={task} onOpen={() => onSeen(task)} />
  );
  const age = formatAge(task.finishedAt ?? task.updatedAt, now);
  return (
    <li
      data-flip={task.id}
      data-flip-group="results"
      className={cn(ROW, "grid gap-1 px-4 py-3 hover:bg-muted/50")}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon
          aria-hidden="true"
          className={cn("size-4 shrink-0", failed ? "text-negative" : "text-positive")}
        />
        <TitleLink task={task} className="text-xs font-medium sm:text-sm" />
        <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground max-sm:hidden">
          {outcome}
          <span className="min-w-14 text-right whitespace-nowrap tabular-nums">{age}</span>
        </div>
      </div>
      <div className={META}>
        <span className="inline-flex items-center gap-3 sm:hidden">
          {outcome}
          <span className="tabular-nums">{age}</span>
        </span>
        <Where task={task} />
        <TaskOrigin task={task} />
        {error && (
          <span className="min-w-24 flex-1 truncate" title={error}>
            {error}
          </span>
        )}
      </div>
    </li>
  );
}

/** One line of the log: what it was, where, what came of it and when. */
function LogRow({ task, now }: { task: TaskDto; now: number }) {
  const status = displayStatus(task);
  const { icon: Icon, label } = STATUS[status];
  const live = status === "running" || status === "queued" || status === "awaiting_input";
  // A task stopped after it pushed still has its branch to open: the icon says how it ended.
  const outcome = task.result ? <Result task={task} /> : <span>{label}</span>;
  return (
    <li
      data-flip={task.id}
      data-flip-group="earlier"
      className={cn(
        ROW,
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-2 py-2 text-xs text-muted-foreground hover:bg-muted/50 sm:grid-cols-[auto_minmax(0,1fr)_11rem_9rem_4.5rem]",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0",
          status === "awaiting_input" && "text-primary",
          status === "running" && "text-info",
          status === "failed" && "text-negative/70",
        )}
      />
      <TitleLink
        task={task}
        className={cn("sm:truncate", live ? "font-medium text-foreground" : "text-foreground/80")}
      />
      <span className="text-right tabular-nums sm:order-last">
        {formatAge(task.finishedAt ?? task.updatedAt, now)}
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 items-center gap-x-3 sm:col-span-1 sm:col-start-auto">
        <Where task={task} />
        <TaskOrigin task={task} />
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 items-center sm:col-span-1 sm:col-start-auto">
        {outcome}
      </span>
    </li>
  );
}

const BOX = "divide-y border bg-card";

/** The rows waiting on an answer, each its own box so that none is lost among the others. */
export function AnswerRows({ tasks, now }: { tasks: readonly TaskDto[]; now: number }) {
  return (
    <ul className="grid min-w-0 gap-2">
      {tasks.map((task) => (
        <AnswerRow key={task.id} task={task} now={now} />
      ))}
    </ul>
  );
}

export function WorkingRows({ tasks }: { tasks: readonly TaskDto[] }) {
  return (
    <ul className={BOX}>
      {tasks.map((task) => (
        <WorkingRow key={task.id} task={task} />
      ))}
    </ul>
  );
}

export function ResultRows({
  tasks,
  now,
  onSeen,
}: {
  tasks: readonly TaskDto[];
  now: number;
  onSeen: (task: TaskDto) => void;
}) {
  return (
    <ul className={BOX}>
      {tasks.map((task) => (
        <ResultRow key={task.id} task={task} now={now} onSeen={onSeen} />
      ))}
    </ul>
  );
}

/** The log has no box: it is the page's long tail, and reads as a list of lines. */
export function LogRows({ tasks, now }: { tasks: readonly TaskDto[]; now: number }) {
  return (
    <ul className="divide-y border-y">
      {tasks.map((task) => (
        <LogRow key={task.id} task={task} now={now} />
      ))}
    </ul>
  );
}

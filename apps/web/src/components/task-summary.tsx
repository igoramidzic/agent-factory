import type { AgentContext, TaskDto } from "@af/core/api-contract";
import {
  ArrowUpRightIcon,
  CopyIcon,
  CpuIcon,
  EllipsisIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  SquareIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { ContextMeter } from "@/components/context-meter";
import { RepositoryLink } from "@/components/repository-link";
import { TaskOrigin } from "@/components/task-origin";
import { TaskTitle } from "@/components/task-title";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CommandProgress } from "./command-progress";
import type { StageTiming, CommandItem } from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import { isGitLabRequest, formatElapsed, taskRepoUrl, taskTarget } from "@/lib/format";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { isStarting, nowDoing } from "@/lib/steps";
import { displayStatus, isActive } from "@/lib/task-list";

/** One line of the chat's details: what it is, then its value. */
function Fact({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2">
      <dt className="flex w-24 shrink-0 items-center gap-1.5 text-muted-foreground">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1">{children}</dd>
    </div>
  );
}

function CopyBranch({ value }: { value: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Branch copied");
    } catch {
      toast.error("Could not copy branch");
    }
  };
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title="Copy branch"
      aria-label="Copy branch"
      onClick={() => void copy()}
    >
      <CopyIcon />
    </Button>
  );
}

function ResultAction({ result }: { result: NonNullable<TaskDto["result"]> }) {
  if (result.kind === "no_changes" || result.kind === "patch") {
    return (
      <span className="text-muted-foreground">
        {result.kind === "patch" ? "Patch only" : "No changes"}
      </span>
    );
  }
  if (!result.url) return null;
  const gitlab = isGitLabRequest(result.url);
  const RequestIcon = gitlab ? GitlabIcon : GitPullRequestIcon;
  const request = gitlab ? "merge request" : "pull request";
  const number = result.kind === "pull_request" ? ` ${gitlab ? "!" : "#"}${result.number}` : "";
  const action = result.kind === "branch" ? "Open" : result.draft ? "View draft" : "View";
  const label = `${action} ${request}${number}`;
  return (
    <Button asChild size="sm">
      <a href={result.url} target="_blank" rel="noreferrer" aria-label={label} data-tour="result">
        <RequestIcon data-icon="inline-start" />
        <span className="hidden sm:inline">{label}</span>
        <span className="sm:hidden">
          {gitlab ? "MR" : "PR"}
          {number}
        </span>
        <ArrowUpRightIcon className="max-sm:hidden" data-icon="inline-end" />
      </a>
    </Button>
  );
}

/** What there is to know about a chat beyond its name: where it works, on what, and for whom. */
export function TaskFacts({ task }: { task: TaskDto }) {
  const target = taskTarget(task);
  return (
    <dl className="grid grid-cols-1 gap-0.5">
      {target && (
        <Fact icon={FolderGit2Icon} label="Repository">
          <RepositoryLink label={target} url={taskRepoUrl(task)} />
        </Fact>
      )}
      {(task.result?.kind === "branch" || task.result?.kind === "pull_request") && (
        <Fact icon={GitBranchIcon} label="Branch">
          <code className="min-w-0 wrap-anywhere select-all">{task.result.branch}</code>
          <CopyBranch value={task.result.branch} />
        </Fact>
      )}
      {task.model && (
        <Fact icon={CpuIcon} label="Model">
          <span className="min-w-0 truncate">
            {modelName(task.model)}
            {task.effort && (
              <span className="text-muted-foreground"> · {EFFORT_LABELS[task.effort]}</span>
            )}
          </span>
        </Fact>
      )}
      {!task.mine && (
        <Fact icon={UserIcon} label="Asked by">
          <span className="min-w-0 truncate">{task.requester?.displayName ?? "someone else"}</span>
        </Fact>
      )}
    </dl>
  );
}

/**
 * The bar over a chat, in one line: where it is and what it is called, then how it stands
 * and what can be done about it. Everything else about it waits behind "Chat details".
 */
export function TaskSummary({
  task,
  step,
  command,
  context,
  timing,
  loading,
  cancelling,
  onCancel,
  actions,
  children,
}: {
  task: TaskDto;
  timing: StageTiming;
  step: string | undefined;
  command?: CommandItem;
  context?: AgentContext;
  loading: boolean;
  cancelling: boolean;
  onCancel?: (() => void) | undefined;
  /** More buttons for the header, which stays in view. */
  actions?: ReactNode;
  /** More about the task, listed with its details. */
  children?: ReactNode;
}) {
  const elapsed = Object.values(timing.durations).reduce((sum, ms) => sum + ms, 0);
  const active = isActive(task);
  const status = displayStatus(task);
  const meter = task.status === "running" && !loading && !cancelling ? context : undefined;
  const target = taskTarget(task);
  const doing =
    active && !cancelling && !loading && task.status !== "awaiting_input"
      ? meter?.compacting
        ? "compacting"
        : nowDoing(task, step)
      : undefined;
  return (
    <header className="@container/header z-10 min-w-0 shrink-0 border-b border-input bg-background text-xs">
      <div
        data-tour="heading"
        className="flex min-h-12 min-w-0 items-center gap-2 px-4 py-1.5 md:px-5"
      >
        {/* Where the chat is, then its name, as a path. */}
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          {target && (
            <div className="flex max-w-40 min-w-0 shrink-0 items-center gap-2 text-muted-foreground @max-[44rem]/header:hidden @min-[60rem]/header:max-w-64">
              <FolderGit2Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="sr-only">Repository:</span>
              <RepositoryLink compact label={target} url={taskRepoUrl(task)} />
              <span aria-hidden="true" className="text-muted-foreground/60">
                /
              </span>
            </div>
          )}
          <h1 title={task.title} className="min-w-0 font-medium tracking-tight">
            <TaskTitle key={task.id} title={task.title} className="block truncate" />
          </h1>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Chat details"
                aria-label="Chat details"
                className="shrink-0 text-muted-foreground"
              >
                <EllipsisIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" aria-label="Chat details" className="w-80 gap-1 p-3">
              <TaskFacts task={task} />
              <div className="flex min-h-7 items-center text-muted-foreground empty:hidden">
                {children}
              </div>
            </PopoverContent>
          </Popover>
          <div className="flex shrink-0 items-center gap-1.5 text-xs @max-[38rem]/header:hidden">
            <TaskOrigin task={task} />
          </div>
        </div>
        {/* How it stands, and while it works, what it is doing right now. */}
        <div
          data-slot="task-progress"
          data-tour="progress"
          className="flex max-w-[45%] min-w-0 items-center gap-2 pl-2"
        >
          {cancelling ? (
            <span
              role="status"
              className="inline-flex h-6 shrink-0 items-center gap-1.5 bg-muted px-2 font-medium text-muted-foreground"
            >
              <SquareIcon aria-hidden="true" className="size-3.5" /> Cancelling…
            </span>
          ) : (
            <StatusBadge
              compact
              mine={task.mine}
              status={status}
              starting={loading || isStarting(task, step)}
            />
          )}
          {command ? null : doing === "compacting" ? (
            <span role="status" className="min-w-0 truncate text-muted-foreground max-lg:hidden">
              <span className="font-medium text-foreground">Automatically compacting.</span> This
              may take a couple of minutes.
            </span>
          ) : (
            doing && (
              <span
                title={doing}
                className="min-w-0 truncate text-muted-foreground @max-[33rem]/header:hidden"
              >
                {doing}
              </span>
            )
          )}
          {doing && !command && (
            <span className="shrink-0 font-mono text-[0.75rem] text-muted-foreground tabular-nums">
              {formatElapsed(elapsed)}
            </span>
          )}
          {meter && <ContextMeter context={meter} />}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden">
          {task.unansweredQuestions && (
            <span className="text-muted-foreground max-sm:hidden">No changes</span>
          )}
          {actions}
          {onCancel && task.mine && status === "awaiting_input" && !cancelling && (
            <Button variant="outline" size="sm" title="Cancel task" onClick={onCancel}>
              <SquareIcon data-icon="inline-start" />{" "}
              <span className="max-[350px]:sr-only">Cancel task</span>
            </Button>
          )}
          {task.result && !task.unansweredQuestions && <ResultAction result={task.result} />}
        </div>
      </div>
      {doing && command && (
        <div className="flex flex-wrap items-baseline gap-x-2 px-4 pb-2 text-muted-foreground md:px-5">
          <CommandProgress item={command} />
        </div>
      )}
    </header>
  );
}

import type { AgentContext, TaskDto } from "@af/core/api-contract";
import {
  ArrowUpRightIcon,
  CopyIcon,
  CpuIcon,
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
import { TimedPipeline } from "@/components/pipeline";
import { RepositoryLink } from "@/components/repository-link";
import { TaskOrigin } from "@/components/task-origin";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import type { StageTiming } from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import { isGitLabRequest, formatElapsed, taskRepoUrl, taskTarget } from "@/lib/format";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { isStarting, nowDoing } from "@/lib/steps";
import { displayStatus, isActive } from "@/lib/task-list";
import { cn } from "@/lib/utils";

/** One fact about the task: what it is, said by its icon and to screen readers. */
function Fact({
  icon: Icon,
  label,
  className,
  children,
}: {
  icon: LucideIcon;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-h-7 max-w-full min-w-0 items-center gap-1.5", className)}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="sr-only">{label}:</span>
      {children}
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

export function TaskSummary({
  task,
  step,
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
  context?: AgentContext;
  loading: boolean;
  cancelling: boolean;
  onCancel?: (() => void) | undefined;
  /** More buttons for the progress bar, which stays in view. */
  actions?: ReactNode;
  /** More about the task, in line under its title. */
  children?: ReactNode;
}) {
  const elapsed = Object.values(timing.durations).reduce((sum, ms) => sum + ms, 0);
  const active = isActive(task);
  const status = displayStatus(task);
  const meter = task.status === "running" && !loading && !cancelling ? context : undefined;
  const target = taskTarget(task);
  return (
    <>
      <div data-tour="heading" className="mb-4 min-w-0 text-xs">
        {/* One fact per item, each led by its own icon, so they read apart when they wrap. */}
        <div className="flex min-h-7 flex-wrap items-center gap-x-5 gap-y-1 text-muted-foreground">
          {target && (
            <Fact icon={FolderGit2Icon} label="Repository">
              <RepositoryLink label={target} url={taskRepoUrl(task)} />
            </Fact>
          )}
          {(task.result?.kind === "branch" || task.result?.kind === "pull_request") && (
            <Fact icon={GitBranchIcon} label="Branch" className="max-sm:order-last max-sm:w-full">
              <code className="min-w-0 truncate select-all">{task.result.branch}</code>
              <CopyBranch value={task.result.branch} />
            </Fact>
          )}
          {task.model && (
            <Fact icon={CpuIcon} label="Model">
              <span
                className="min-w-0 truncate"
                title={`${modelName(task.model)}${task.effort ? `, ${EFFORT_LABELS[task.effort].toLowerCase()} thinking` : ""}`}
              >
                {modelName(task.model)}
                {task.effort && (
                  <span className="text-muted-foreground/70"> · {EFFORT_LABELS[task.effort]}</span>
                )}
              </span>
            </Fact>
          )}
          {!task.mine && (
            <Fact icon={UserIcon} label="Asked by">
              <span className="min-w-0 truncate">
                {task.requester?.displayName ?? "someone else"}
              </span>
            </Fact>
          )}
          <TaskOrigin task={task} />
          {children}
        </div>
      </div>

      <section
        aria-label="Task progress"
        data-slot="task-progress"
        data-tour="progress"
        className="@container sticky top-[calc(var(--header-height)-1px)] z-10 grid grid-cols-1 gap-3 border-y border-input bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))] px-4 py-3 text-xs shadow-[0_4px_8px_-4px_rgb(0_0_0/0.16)] max-md:-mx-4 md:border-x md:px-5 md:py-4 dark:bg-card dark:shadow-black/50"
      >
        {/* Beside an open panel there is less room: the step is cut short, not the buttons moved. */}
        <div className="flex min-h-7 flex-wrap items-center gap-x-1.5 gap-y-1 sm:flex-nowrap sm:gap-x-3">
          {cancelling ? (
            <span
              role="status"
              className="inline-flex h-6 items-center gap-1.5 bg-muted px-2 font-medium text-muted-foreground"
            >
              <SquareIcon aria-hidden="true" className="size-3.5" /> Cancelling…
            </span>
          ) : (
            <StatusBadge
              mine={task.mine}
              status={status}
              starting={loading || isStarting(task, step)}
            />
          )}
          {active &&
            !cancelling &&
            !loading &&
            task.status !== "awaiting_input" &&
            (meter?.compacting ? (
              <span
                role="status"
                className="min-w-0 text-muted-foreground max-sm:order-last max-sm:w-full"
              >
                <span className="font-medium text-foreground">Automatically compacting.</span> This
                may take a couple of minutes.
              </span>
            ) : (
              <span className="min-w-0 truncate text-muted-foreground max-sm:order-last max-sm:w-full">
                {nowDoing(task, step)}
              </span>
            ))}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {meter && <ContextMeter context={meter} />}
            <span className="font-mono text-[0.75rem] text-muted-foreground tabular-nums sm:text-[0.8125rem]">
              {loading ? "…" : formatElapsed(elapsed)}
            </span>
          </span>
          {actions}
          {task.unansweredQuestions && (
            <span className="hidden sm:inline text-muted-foreground">No changes</span>
          )}
          {onCancel && task.mine && status === "awaiting_input" && !cancelling && (
            <Button variant="outline" size="sm" title="Cancel task" onClick={onCancel}>
              <SquareIcon data-icon="inline-start" />{" "}
              <span className="sm:@max-md:sr-only max-[350px]:sr-only">Cancel task</span>
            </Button>
          )}
          {task.result && !task.unansweredQuestions && <ResultAction result={task.result} />}
        </div>
        {/* Mount the bar at its measured widths. Only subsequent live updates transition. */}
        {task.workflow === "conversation" ? (
          <span className="text-muted-foreground">Chat only. No repository access or changes.</span>
        ) : loading ? (
          <div aria-hidden="true" className="h-11 sm:h-13" />
        ) : (
          <TimedPipeline timing={timing} status={status} />
        )}
      </section>
    </>
  );
}

import type { TaskDto } from "@af/core/api-contract";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CopyIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  SquareIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { AgentLabel } from "@/components/agents";
import { TimedPipeline } from "@/components/pipeline";
import { RepositoryLink } from "@/components/repository-link";
import { TaskOrigin } from "@/components/task-origin";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import type { Activity, StageTiming } from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import { isGitLabRequest, formatAge, formatElapsed, taskRepoUrl, taskTarget } from "@/lib/format";
import { EFFORT_LABELS, modelName } from "@/lib/models";
import { isStarting, nowDoing } from "@/lib/steps";
import { isActive } from "@/lib/task-list";
import { cn } from "@/lib/utils";

function CopyButton({ label, value }: { label: "Task ID" | "Branch"; value: string }) {
  const action = label === "Task ID" ? "Copy task ID" : "Copy branch";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}`);
    }
  };
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title={action}
      aria-label={action}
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
  now,
  step,
  timing,
  activity,
  loading,
  cancelling,
  onCancel,
  actions,
  children,
}: {
  task: TaskDto;
  now: number;
  timing: StageTiming;
  step: string | undefined;
  activity: Pick<Activity, "agent" | "toolCalls">;
  loading: boolean;
  cancelling: boolean;
  onCancel?: (() => void) | undefined;
  /** More buttons for the progress bar, which stays in view. */
  actions?: ReactNode;
  /** Under Task details. Null leaves the details out. */
  children?: ReactNode;
}) {
  const elapsed = Object.values(timing.durations).reduce((sum, ms) => sum + ms, 0);
  const active = isActive(task);
  const target = taskTarget(task);
  return (
    <>
      <Collapsible data-tour="heading" className="mb-4 min-w-0 text-xs">
        {/* Both rows keep their height as buttons come and go with the task's state. */}
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          {target && <RepositoryLink label={target} url={taskRepoUrl(task)} />}
          {(task.result?.kind === "branch" || task.result?.kind === "pull_request") && (
            <div className="flex min-w-0 items-center gap-1.5 max-sm:order-last max-sm:w-full">
              <GitBranchIcon className="size-3.5 shrink-0" />
              <code className="min-w-0 select-all">{task.result.branch}</code>
              <CopyButton label="Branch" value={task.result.branch} />
            </div>
          )}
          {!task.mine && <span>Asked by {task.requester?.displayName ?? "someone else"}</span>}
          <TaskOrigin task={task} />
          {task.model && (
            <span className="min-w-0 truncate" title={task.model}>
              Model · {modelName(task.model)}
              {task.effort && ` · ${EFFORT_LABELS[task.effort]} thinking`}
            </span>
          )}
          {children !== null && (
            <CollapsibleTrigger className="ml-auto h-7 items-center gap-1 font-medium text-muted-foreground hover:text-foreground">
              Task details
              <ChevronDownIcon className="size-3.5 motion-safe:transition-transform group-aria-expanded/trigger:rotate-180" />
            </CollapsibleTrigger>
          )}
        </div>
        <CollapsibleContent>
          <div className="mt-2 grid gap-4 border bg-card p-4">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-muted-foreground [&_dd]:text-right [&_dd]:text-foreground">
              <dt>Created</dt>
              <dd title={task.createdAt}>{formatAge(task.createdAt, now)}</dd>
              <dt>Review rounds</dt>
              <dd>{task.reviewRounds}</dd>
              <dt>Turns</dt>
              <dd>{task.turns}</dd>
              <dt>Tool calls</dt>
              <dd>{loading ? "…" : activity.toolCalls}</dd>
              {task.result?.kind === "branch" && task.result.commit && (
                <>
                  <dt>Commit</dt>
                  <dd className="font-mono">{task.result.commit.slice(0, 12)}</dd>
                </>
              )}
              <dt>Task ID</dt>
              <dd className="flex items-center justify-end gap-1">
                <code className="truncate" title={task.id}>
                  {task.id}
                </code>
                <CopyButton label="Task ID" value={task.id} />
              </dd>
            </dl>
            {children}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <section
        aria-label="Task progress"
        data-slot="task-progress"
        data-tour="progress"
        className="@container sticky top-[calc(var(--header-height)-1px)] z-10 grid grid-cols-1 gap-3 border-y border-input bg-[color-mix(in_oklch,var(--muted)_40%,var(--card))] px-4 py-3 text-xs shadow-[0_4px_8px_-4px_rgb(0_0_0/0.16)] max-md:-mx-4 md:border-x md:px-5 md:py-4 dark:bg-card dark:shadow-black/50"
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
              status={task.status}
              starting={loading || isStarting(task, step)}
            />
          )}
          {active && !cancelling && !loading && task.status !== "awaiting_input" && (
            <div className="flex min-w-0 items-center gap-2 overflow-hidden text-muted-foreground max-sm:order-last max-sm:w-full">
              {task.status === "running" && (
                <AgentLabel
                  role={activity.agent}
                  className="shrink-0 text-foreground @max-lg:hidden"
                />
              )}
              <span className={activity.agent === "reviewer" ? "truncate sm:hidden" : "truncate"}>
                {nowDoing(task, step)}
              </span>
            </div>
          )}
          <span className="ml-auto shrink-0 font-mono text-[0.75rem] text-muted-foreground tabular-nums sm:text-[0.8125rem]">
            {loading ? "…" : formatElapsed(elapsed)}
          </span>
          {actions}
          {onCancel && task.mine && active && !cancelling && (
            <Button variant="outline" size="sm" title="Cancel task" onClick={onCancel}>
              <SquareIcon data-icon="inline-start" />{" "}
              <span
                className={cn(
                  "sm:@max-md:sr-only",
                  task.result ? "max-sm:sr-only" : "max-[380px]:sr-only",
                )}
              >
                Cancel task
              </span>
            </Button>
          )}
          {task.result && <ResultAction result={task.result} />}
        </div>
        {/* Mount the bar at its measured widths. Only subsequent live updates transition. */}
        {loading ? (
          <div aria-hidden="true" className="h-11 sm:h-13" />
        ) : (
          <TimedPipeline timing={timing} status={task.status} />
        )}
      </section>
    </>
  );
}

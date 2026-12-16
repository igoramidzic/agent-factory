import type { TaskDto } from "@af/core/api-contract";
import {
  ChevronDownIcon,
  CopyIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { AgentLabel } from "@/components/agents";
import { Pipeline } from "@/components/pipeline";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { Activity } from "@/lib/activity";
import { formatAge, formatDuration, taskElapsedMs } from "@/lib/format";
import { isStarting, nowDoing } from "@/lib/steps";
import { isActive } from "@/lib/task-list";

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

function Result({ result }: { result: NonNullable<TaskDto["result"]> }) {
  if (result.kind === "no_changes" || result.kind === "patch") {
    return <p className="font-medium">{result.kind === "patch" ? "Patch only" : "No changes"}</p>;
  }
  const gitlab = result.url?.includes("/merge_requests/");
  const request = gitlab ? "merge request" : "pull request";
  return (
    <div className="grid min-w-0 gap-2">
      {result.url && (
        <Button asChild>
          <a href={result.url} target="_blank" rel="noreferrer">
            <GitPullRequestIcon data-icon="inline-start" />
            {result.kind === "pull_request"
              ? `${result.draft ? "Draft" : "View"} ${request} ${gitlab ? "!" : "#"}${result.number}`
              : `Open ${request}`}
          </a>
        </Button>
      )}
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <GitBranchIcon className="size-3.5 shrink-0" />
        <code className="min-w-0 flex-1 select-all">{result.branch}</code>
        <CopyButton label="Branch" value={result.branch} />
      </div>
    </div>
  );
}

export function TaskSummary({
  task,
  now,
  step,
  activity,
  loading,
  cancelling,
  onCancel,
  onDelete,
  children,
}: {
  task: TaskDto;
  now: number;
  step: string | undefined;
  activity: Pick<Activity, "agent" | "toolCalls">;
  loading: boolean;
  cancelling: boolean;
  onCancel: () => void;
  onDelete: () => void;
  children?: ReactNode;
}) {
  const elapsed = taskElapsedMs(task, now);
  const active = isActive(task);
  return (
    <Card className="min-w-0 gap-0 divide-y py-0 lg:sticky lg:top-[calc(3rem+1.5rem)] lg:col-start-2 lg:row-start-1 lg:max-h-[calc(100svh-6rem)] lg:overflow-y-auto">
      <CardContent className="grid grid-cols-1 gap-4 py-4">
        <div className="flex items-center justify-between gap-2">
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
          {elapsed !== null && (
            <span className="font-mono tabular-nums text-muted-foreground">
              {formatDuration(elapsed)}
            </span>
          )}
        </div>
        {task.status !== "completed" && (
          <div className="grid gap-2">
            <Pipeline task={task} step={step} />
            {active && !cancelling && !loading && task.status !== "awaiting_input" && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                {task.status === "running" && (
                  <AgentLabel role={activity.agent} className="text-foreground" />
                )}
                {nowDoing(task, step)}
              </p>
            )}
          </div>
        )}
        {task.result && <Result result={task.result} />}
        {task.mine && active && !cancelling && (
          <Button variant="outline" onClick={onCancel}>
            <SquareIcon data-icon="inline-start" /> Cancel task
          </Button>
        )}
      </CardContent>
      {children}
      <CardContent className="relative py-3">
        <Collapsible className="min-w-0">
          <CollapsibleTrigger className="h-7 w-fit items-center gap-1 font-medium text-muted-foreground hover:text-foreground">
            Task details{" "}
            <ChevronDownIcon className="size-3.5 motion-safe:transition-transform group-aria-expanded/trigger:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <dl className="pt-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-muted-foreground [&_dd]:text-right [&_dd]:text-foreground">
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
          </CollapsibleContent>
        </Collapsible>
        {task.mine && !active && (
          <Button
            variant="ghost"
            size="sm"
            className="absolute top-3 right-3 text-muted-foreground hover:text-destructive"
            onClick={onDelete}
          >
            <Trash2Icon data-icon="inline-start" /> Delete
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

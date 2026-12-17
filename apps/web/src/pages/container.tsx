import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";
import { ApiError } from "@af/client/browser";
import type { RunnerDetailResponse, RunnerDto } from "@af/core/api-contract";
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { Timeline } from "@/components/timeline";
import { StatusBadge } from "@/components/status-badge";
import { UsageChart, type ChartMark } from "@/components/usage-chart";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSandboxes } from "@/hooks/use-sandboxes";
import { useTaskEvents } from "@/hooks/use-task-events";
import { buildTimeline } from "@/lib/activity";
import { useNow } from "@/hooks/use-now";
import { isUp, useRunner } from "@/hooks/use-runners";
import { errorMessage, formatAge, formatClock, formatDuration, formatMemory } from "@/lib/format";
import { lifeParts, stepColor, stepLabel, stepTotals } from "@/lib/runner-life";
import { cn } from "@/lib/utils";

const STATE: Record<RunnerDto["state"], string> = {
  starting: "Starting",
  running: "Running",
  ended: "Ended",
  lost: "Stopped responding",
  missing: "Never started",
};

const back = (
  <Button variant="ghost" size="sm" asChild className="-ml-2 w-fit">
    <Link to="/containers">
      <ArrowLeftIcon data-icon="inline-start" /> Containers
    </Link>
  </Button>
);

/** A local sandbox has live stats and task events, but no runner history. */
export function SandboxPage() {
  const { id } = useParams();
  const query = useSandboxes();
  const sandbox = query.data?.sandboxes.find((entry) => entry.id === id);
  const now = useNow();
  if (query.isPending) return null;
  if (!sandbox)
    return (
      <Page>
        {back}
        <Alert>
          <AlertDescription>
            {query.error ? errorMessage(query.error) : "This container is no longer available."}
          </AlertDescription>
        </Alert>
      </Page>
    );

  const { task, createdAt } = sandbox;
  return (
    <Page className="grid-cols-1">
      {back}
      <PageHeader
        title="Container details"
        description={
          <span className="capitalize">
            {sandbox.status} · {query.data?.runtime}
          </span>
        }
        actions={
          task && (
            <Button variant="outline" size="sm" asChild>
              <Link to={`/tasks/${task.id}`}>
                View task <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          )
        }
      />
      <Card>
        <CardContent className="grid gap-5">
          <dl className="m-0 grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Figure label="CPU">{percent(sandbox.cpuPercent)}</Figure>
            <Figure label="Memory">
              {sandbox.memUsedMb === null ? "–" : formatMemory(sandbox.memUsedMb)}
              {sandbox.memLimitMb !== null && <Unit>of {formatMemory(sandbox.memLimitMb)}</Unit>}
            </Figure>
            <Figure label="Created">{createdAt ? formatAge(createdAt, now) : "–"}</Figure>
          </dl>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 border-t pt-4 text-xs wrap-anywhere">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-mono select-all">{sandbox.id}</dd>
            <dt className="text-muted-foreground">Image</dt>
            <dd className="font-mono">{sandbox.image}</dd>
            {task && (
              <>
                <dt className="text-muted-foreground">Task</dt>
                <dd>
                  <Link className="hover:underline" to={`/tasks/${task.id}`}>
                    {task.title}
                  </Link>
                </dd>
              </>
            )}
          </dl>
        </CardContent>
      </Card>
      {task && <TaskLogs taskId={task.id} />}
    </Page>
  );
}

function TaskLogs({ taskId }: { taskId: string }) {
  const feed = useTaskEvents(taskId);
  const logs = useMemo(
    () =>
      buildTimeline(feed.events).filter(
        (item) =>
          item.kind === "log" ||
          item.kind === "tool" ||
          item.kind === "checks" ||
          item.kind === "step",
      ),
    [feed.events],
  );
  return (
    <Card className="gap-0 py-0 wrap-anywhere">
      <CardHeader className="border-b py-3">
        <CardTitle>Task logs</CardTitle>
      </CardHeader>
      <CardContent className="py-2">
        {feed.error && (
          <Alert variant="destructive">
            <AlertDescription>{feed.error}</AlertDescription>
          </Alert>
        )}
        {logs.length ? (
          <Timeline items={logs} logs />
        ) : (
          !feed.error && (
            <p className="py-2 text-xs text-muted-foreground">
              {feed.loading ? "Loading logs…" : "No log entries yet."}
            </p>
          )
        )}
      </CardContent>
    </Card>
  );
}

/** One container: what it worked on, where its time went, and what that took. */
export function ContainerPage() {
  const { id = "" } = useParams();
  const query = useRunner(id);

  if (query.isPending) return null;
  if (!query.data) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Page>
        {back}
        <PageHeader title={<span className="font-mono">{id}</span>} />
        <Alert variant={gone ? "default" : "destructive"}>
          <AlertDescription>
            {gone ? "No such container." : errorMessage(query.error)}
          </AlertDescription>
        </Alert>
      </Page>
    );
  }
  return <Detail data={query.data} />;
}

function Detail({ data }: { data: RunnerDetailResponse }) {
  const now = useNow();
  const { runner, samples, tasks, logsUrl } = data;
  const { client } = useSession();
  const cache = useQueryClient();
  const release = useMutation({
    mutationFn: ({ taskId, deadline }: { taskId: string; deadline: string }) =>
      client.releaseWorkspace(taskId, deadline),
    onSuccess: (task) => {
      applyTaskChange(cache, { kind: "upsert", task });
      toast.success("Workspace released. You can still follow up anytime.");
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: () => cache.invalidateQueries({ queryKey: ["runners"] }),
  });
  const idle =
    runner.state === "running" && runner.warmExpiresAt && Date.parse(runner.warmExpiresAt) > now;
  const reservation =
    idle && runner.task?.mine && runner.warmExpiresAt
      ? { taskId: runner.task.id, deadline: runner.warmExpiresAt }
      : null;
  const up = isUp(runner);
  const start = new Date(runner.startedAt).getTime();
  const lastSeen = runner.endedAt ?? runner.seenAt;
  const end = up ? now : lastSeen ? new Date(lastSeen).getTime() : start;
  const worked = tasks.length > 0 ? tasks : runner.task ? [runner.task] : [];
  const marks = useMemo<ChartMark[]>(
    () => data.steps.map((step) => ({ at: step.at, label: stepLabel(step.step) })),
    [data.steps],
  );

  return (
    <Page>
      {back}
      <PageHeader
        title="Container details"
        description={
          <>
            <span className="block font-mono break-all select-all">{runner.id}</span>
            <span className={cn(["lost", "missing"].includes(runner.state) && "text-negative")}>
              {idle ? "Idle" : STATE[runner.state]} · started {formatClock(runner.startedAt)} (
              {formatAge(runner.startedAt, now)})
              {lastSeen && !up && <> · ended {formatClock(lastSeen)}</>}
            </span>
          </>
        }
        actions={
          <>
            {reservation && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={release.isPending}
                onClick={() => release.mutate(reservation)}
              >
                {release.isPending ? "Releasing…" : "Release workspace"}
              </Button>
            )}
            {logsUrl && (
              <Button variant="outline" size="sm" asChild>
                <a href={logsUrl} target="_blank" rel="noreferrer">
                  Container logs <ExternalLinkIcon data-icon="inline-end" />
                </a>
              </Button>
            )}
          </>
        }
      />

      <Card className="gap-2 pb-0">
        <CardHeader>
          <CardTitle>Worked on</CardTitle>
        </CardHeader>
        {worked.length === 0 ? (
          <CardContent className="pb-4 text-xs text-muted-foreground">
            {runner.othersTask ? "Someone else's task." : "It found nothing to do."}
          </CardContent>
        ) : (
          <ul className="divide-y">
            {worked.map((entry) => (
              <li key={entry.id}>
                <Link
                  to={`/tasks/${entry.id}`}
                  className="flex items-center gap-3 px-(--card-spacing) py-2.5 text-xs transition-colors hover:bg-muted/50"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{entry.title}</span>
                  <StatusBadge
                    status={entry.status}
                    starting={up && runner.task?.id === entry.id}
                    mine={"mine" in entry ? entry.mine : (runner.task?.mine ?? true)}
                  />
                  {"to" in entry && (
                    <span className="hidden shrink-0 font-mono text-muted-foreground tabular-nums sm:block">
                      {formatClock(entry.from)}–{formatClock(entry.to)}
                    </span>
                  )}
                  <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardContent>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Figure label="CPU peak" high={(runner.cpuPeakPercent ?? 0) >= 90}>
              {runner.cpuPeakPercent === null ? "–" : `${Math.round(runner.cpuPeakPercent)}%`}
              {runner.cpus !== null && (
                <Unit>
                  of {runner.cpus} CPU{runner.cpus === 1 ? "" : "s"}
                </Unit>
              )}
            </Figure>
            <Figure label="CPU on average">
              {average(samples) === null ? "–" : `${Math.round(average(samples)!)}%`}
            </Figure>
            <Figure
              label="Memory peak"
              high={
                runner.memPeakMb !== null &&
                !!runner.memLimitMb &&
                runner.memPeakMb / runner.memLimitMb >= 0.9
              }
            >
              {runner.memPeakMb === null ? "–" : formatMemory(runner.memPeakMb)}
              {runner.memLimitMb && <Unit>of {formatMemory(runner.memLimitMb)}</Unit>}
            </Figure>
            <Figure label={up ? "Up for" : "Ran for"}>{formatDuration(end - start)}</Figure>
          </dl>
        </CardContent>
      </Card>

      <TimeCard data={data} from={start} to={end} up={up} />

      <Card>
        <CardHeader>
          <CardTitle>Load over time</CardTitle>
        </CardHeader>
        <CardContent>
          {samples.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {up
                ? "No reports from it yet."
                : "No reports from it are kept: they go after 30 days, or it never reported."}
            </p>
          ) : (
            <UsageChart
              samples={samples}
              memLimitMb={runner.memLimitMb}
              marks={marks}
              from={start}
              to={end}
            />
          )}
        </CardContent>
      </Card>
    </Page>
  );
}

function average(samples: RunnerDetailResponse["samples"]): number | null {
  const values = samples.map((s) => s.cpuPercent).filter((v): v is number => v !== null);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

const ENDING: Record<RunnerDto["state"], string> = {
  starting: "still starting",
  running: "still running",
  ended: "it exited by itself",
  lost: "it stopped responding",
  missing: "it never reported in",
};

/**
 * Its life at a glance: one bar cut at each step its task began, and per step how long it
 * took and what that cost. The task's own page has the blow-by-blow.
 */
function TimeCard({
  data,
  from,
  to,
  up,
}: {
  data: RunnerDetailResponse;
  from: number;
  to: number;
  up: boolean;
}) {
  const { runner, samples, steps } = data;
  const parts = useMemo(() => lifeParts(steps, from, to), [steps, from, to]);
  const totals = useMemo(() => stepTotals(parts, samples), [parts, samples]);
  const span = Math.max(1, to - from);
  const firstReport = samples[0] ? new Date(samples[0].at).getTime() : null;

  return (
    <Card className="gap-3 pb-0">
      <CardHeader>
        <CardTitle>Where the time went</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">
        <div
          className="flex h-3 w-full gap-px overflow-hidden bg-muted"
          role="img"
          aria-label="Its life, step by step"
        >
          {parts.map((part) => (
            <Tooltip key={`${part.step}-${part.from}`}>
              <TooltipTrigger asChild>
                <span
                  className={cn("h-full min-w-px", up && part.to === to && "animate-pulse")}
                  style={{
                    width: `${(100 * (part.to - part.from)) / span}%`,
                    background: stepColor(part.step),
                  }}
                />
              </TooltipTrigger>
              <TooltipContent>
                {stepLabel(part.step)} · {formatDuration(part.to - part.from)} ·{" "}
                {formatClock(new Date(part.from).toISOString())}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <div className="flex justify-between font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
          <span>{formatClock(new Date(from).toISOString())}</span>
          <span>{up ? "now" : formatClock(new Date(to).toISOString())}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          Asked for at {formatClock(runner.startedAt)}
          {firstReport !== null && (
            <>, reported in after {formatDuration(firstReport - from)}</>
          )}; {ENDING[runner.state]}
          {!up && <> after {formatDuration(to - from)}</>}.
        </p>
      </CardContent>
      {totals.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Step</TableHead>
              <TableHead className="text-right">Time</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Share</TableHead>
              <TableHead className="text-right">CPU avg</TableHead>
              <TableHead className="hidden text-right sm:table-cell">CPU peak</TableHead>
              <TableHead className="pr-4 text-right">Memory peak</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {totals.map((total) => (
              <TableRow key={total.step}>
                <TableCell className="pl-4">
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0"
                      style={{ background: stepColor(total.step) }}
                    />
                    {total.label}
                    {total.times > 1 && (
                      <span className="text-muted-foreground">×{total.times}</span>
                    )}
                  </span>
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {formatDuration(total.ms)}
                </TableCell>
                <TableCell className="hidden text-right font-mono text-muted-foreground tabular-nums sm:table-cell">
                  {Math.round((100 * total.ms) / span)}%
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {percent(total.cpuAverage)}
                </TableCell>
                <TableCell
                  className={cn(
                    "hidden text-right font-mono tabular-nums sm:table-cell",
                    (total.cpuPeak ?? 0) >= 90 && "text-negative",
                  )}
                >
                  {percent(total.cpuPeak)}
                </TableCell>
                <TableCell
                  className={cn(
                    "pr-4 text-right font-mono tabular-nums",
                    total.memPeakMb !== null &&
                      !!runner.memLimitMb &&
                      total.memPeakMb / runner.memLimitMb >= 0.9 &&
                      "text-negative",
                  )}
                >
                  {total.memPeakMb === null ? "–" : formatMemory(total.memPeakMb)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

const percent = (value: number | null) => (value === null ? "–" : `${Math.round(value)}%`);

function Figure({
  label,
  high = false,
  children,
}: {
  label: string;
  high?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "m-0 flex flex-wrap items-baseline gap-1.5 text-2xl leading-none font-semibold tracking-tight tabular-nums",
          high && "text-negative",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function Unit({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs font-normal tracking-normal text-muted-foreground">{children}</span>
  );
}

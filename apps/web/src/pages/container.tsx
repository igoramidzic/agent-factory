import { ApiError } from "@af/client/browser";
import type { RunnerDetailResponse, RunnerDto } from "@af/core/api-contract";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { StatusBadge } from "@/components/status-badge";
import { Timeline } from "@/components/timeline";
import { UsageChart, type ChartMark } from "@/components/usage-chart";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { isUp, useRunner } from "@/hooks/use-runners";
import { useTaskEvents } from "@/hooks/use-task-events";
import { buildTimeline } from "@/lib/activity";
import { errorMessage, formatAge, formatClock, formatDuration, formatMemory } from "@/lib/format";
import { STEP_LABEL } from "@/lib/steps";
import { cn } from "@/lib/utils";

const STATE: Record<RunnerDto["state"], string> = {
  starting: "Starting",
  running: "Running",
  ended: "Ended",
  lost: "Stopped responding",
  missing: "Never started",
};

/** Events this long before a runner's start or after its end still belong to it. */
const SLACK_MS = 10_000;

/** One container: what it worked on, what that took over time, and what happened in it. */
export function ContainerPage() {
  const { id = "" } = useParams();
  const query = useRunner(id);

  const back = (
    <Button variant="ghost" size="sm" asChild className="-ml-2 w-fit">
      <Link to="/containers">
        <ArrowLeftIcon data-icon="inline-start" /> Containers
      </Link>
    </Button>
  );

  if (query.isPending) {
    return (
      <Page>
        {back}
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-56" />
      </Page>
    );
  }
  if (!query.data) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Page>
        {back}
        <PageHeader title={<span className="font-mono">{id}</span>} />
        <Alert variant={gone ? "default" : "destructive"}>
          <AlertDescription>
            {gone
              ? "No such container. Ended ones are kept for 7 days."
              : errorMessage(query.error)}
          </AlertDescription>
        </Alert>
      </Page>
    );
  }
  return <Detail data={query.data} back={back} />;
}

function Detail({ data, back }: { data: RunnerDetailResponse; back: ReactNode }) {
  const now = useNow();
  const { runner, samples, tasks, logsUrl } = data;
  const up = isUp(runner);
  const start = new Date(runner.startedAt).getTime();
  const lastSeen = runner.endedAt ?? runner.seenAt;
  const end = up ? now : lastSeen ? new Date(lastSeen).getTime() : start;
  // Tasks it worked on, newest last; the activity shown is the last one's.
  const task = tasks.at(-1) ?? (runner.task && { ...runner.task, from: runner.startedAt });

  return (
    <Page>
      {back}
      <PageHeader
        title={<span className="font-mono text-lg break-all">{runner.id}</span>}
        description={
          <span className={cn(["lost", "missing"].includes(runner.state) && "text-negative")}>
            {STATE[runner.state]} · started {formatClock(runner.startedAt)} (
            {formatAge(runner.startedAt, now)})
            {lastSeen && !up && <> · ended {formatClock(lastSeen)}</>}
          </span>
        }
        actions={
          logsUrl && (
            <Button variant="outline" size="sm" asChild>
              <a href={logsUrl} target="_blank" rel="noreferrer">
                Container logs <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
          )
        }
      />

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

      <Card className="gap-2 pb-0">
        <CardHeader>
          <CardTitle>{tasks.length > 1 ? "Tasks" : "Task"}</CardTitle>
        </CardHeader>
        {tasks.length === 0 && !runner.task ? (
          <CardContent className="pb-4 text-xs text-muted-foreground">
            {runner.othersTask ? "Someone else's task." : "It found nothing to do."}
          </CardContent>
        ) : (
          <ul className="divide-y">
            {(tasks.length > 0 ? tasks : [task!]).map((entry) => (
              <li
                key={entry.id}
                className="flex items-center gap-3 px-(--card-spacing) py-2.5 text-xs"
              >
                <Link
                  to={`/tasks/${entry.id}`}
                  className="min-w-0 flex-1 truncate font-medium hover:underline"
                >
                  {entry.title}
                </Link>
                <StatusBadge status={entry.status} />
                {"to" in entry && (
                  <span className="hidden shrink-0 font-mono text-muted-foreground tabular-nums sm:block">
                    {formatClock(entry.from)}–{formatClock(entry.to)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {task ? (
        <TaskSections data={data} taskId={task.id} from={start} to={end} up={up} />
      ) : (
        <LoadCard data={data} marks={[]} from={start} to={end} />
      )}
    </Page>
  );
}

function average(samples: RunnerDetailResponse["samples"]): number | null {
  const values = samples.map((s) => s.cpuPercent).filter((v): v is number => v !== null);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** The load over time, and what happened while it ran: both from the task's events. */
function TaskSections({
  data,
  taskId,
  from,
  to,
  up,
}: {
  data: RunnerDetailResponse;
  taskId: string;
  from: number;
  to: number;
  up: boolean;
}) {
  const feed = useTaskEvents(taskId);
  const inWindow = useMemo(
    () =>
      feed.events.filter((event) => {
        const at = new Date(event.createdAt).getTime();
        return at >= from - SLACK_MS && (up || at <= to + SLACK_MS);
      }),
    [feed.events, from, to, up],
  );
  const marks = useMemo<ChartMark[]>(
    () =>
      inWindow
        .filter((event) => event.type === "step.started")
        .map((event) => {
          const step = typeof event.payload.step === "string" ? event.payload.step : "";
          return { at: event.createdAt, label: STEP_LABEL[step] ?? step };
        }),
    [inWindow],
  );
  const items = useMemo(() => buildTimeline(inWindow), [inWindow]);

  return (
    <>
      <LoadCard data={data} marks={marks} from={from} to={to} />
      <Card className="gap-2 pb-0">
        <CardHeader>
          <CardTitle>What happened in it</CardTitle>
        </CardHeader>
        {feed.error ? (
          <CardContent className="pb-4">
            <Alert variant="destructive">
              <AlertDescription>{feed.error}</AlertDescription>
            </Alert>
          </CardContent>
        ) : feed.loading ? (
          <CardContent className="pb-4">
            <Skeleton className="h-24" />
          </CardContent>
        ) : items.length === 0 ? (
          <CardContent className="pb-4 text-xs text-muted-foreground">
            Nothing was recorded for the task while it ran here.
          </CardContent>
        ) : (
          <div className="px-(--card-spacing)">
            <Timeline items={items} live={up} />
          </div>
        )}
      </Card>
    </>
  );
}

function LoadCard({
  data,
  marks,
  from,
  to,
}: {
  data: RunnerDetailResponse;
  marks: readonly ChartMark[];
  from: number;
  to: number;
}) {
  const { runner, samples } = data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Load over time</CardTitle>
      </CardHeader>
      <CardContent>
        {samples.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {isUp(runner)
              ? "No reports from it yet."
              : "No reports from it were kept: it ran before the factory kept them, or never reported."}
          </p>
        ) : (
          <UsageChart
            samples={samples}
            memLimitMb={runner.memLimitMb}
            marks={marks}
            from={from}
            to={to}
          />
        )}
      </CardContent>
    </Card>
  );
}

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
          "m-0 flex items-baseline gap-1.5 text-2xl leading-none font-semibold tracking-tight tabular-nums",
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

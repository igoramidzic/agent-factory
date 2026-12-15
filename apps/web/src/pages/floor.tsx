import type { TaskDto } from "@af/core/api-contract";
import { BotIcon } from "lucide-react";
import { Link } from "react-router";
import { AgentCard } from "@/components/agent-card";
import { Page, PageHeader } from "@/components/layout/page";
import { RunnerTable } from "@/components/runner-list";
import { SandboxList } from "@/components/sandbox-list";
import { STATUS, StatusIcon } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { isUp, useRunners } from "@/hooks/use-runners";
import { useSandboxes } from "@/hooks/use-sandboxes";
import { isActive, useRecentTasks } from "@/hooks/use-tasks";
import { errorMessage, formatAge, taskTarget } from "@/lib/format";
import { cn } from "@/lib/utils";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Tasks that need the person come first, then the ones being worked on, then the queue. */
const ORDER: Record<string, number> = { awaiting_input: 0, running: 1, queued: 2 };
/** Someone else's question is not for this person to answer: it waits at the end. */
const rank = (task: TaskDto): number =>
  task.status === "awaiting_input" && !task.mine ? 3 : (ORDER[task.status] ?? 9);

function Stat({
  status,
  label,
  value,
}: {
  status: TaskDto["status"];
  label?: string;
  value: number;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <StatusIcon status={status} className={cn(value === 0 && "text-muted-foreground")} />
        {label ?? STATUS[status].label}
      </dt>
      <dd
        className={cn(
          "m-0 text-2xl leading-none font-semibold tracking-tight",
          value === 0 && "text-muted-foreground",
          value > 0 && status === "awaiting_input" && "text-warning",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function FloorPage() {
  const tasks = useRecentTasks();
  const containers = useSandboxes();
  const runners = useRunners().data;
  const up = runners?.runners.filter(isUp) ?? [];
  const sandboxes = containers.data?.sandboxes ?? [];
  const now = useNow();
  const all = tasks.data ?? [];
  const active = all
    .filter(isActive)
    .sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
  const count = (status: TaskDto["status"]) => all.filter((task) => task.status === status).length;
  const doneToday = all.filter(
    (task) =>
      task.status === "completed" &&
      task.finishedAt &&
      now - new Date(task.finishedAt).getTime() < DAY_MS,
  ).length;
  const finished = all
    .filter((task) => !isActive(task))
    .sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt))
    .slice(0, 5);

  return (
    <Page>
      <PageHeader title="Agents" />

      {tasks.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(tasks.error)}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Stat status="running" value={count("running")} />
            <Stat
              status="awaiting_input"
              value={all.filter((task) => task.status === "awaiting_input" && task.mine).length}
            />
            <Stat status="queued" value={count("queued")} />
            <Stat status="completed" label="Done today" value={doneToday} />
          </dl>
        </CardContent>
      </Card>

      <section className="grid gap-3" aria-labelledby="in-progress">
        <h2 id="in-progress" className="text-sm font-medium">
          In progress
        </h2>
        {tasks.isPending ? (
          <div className="grid gap-3 md:grid-cols-2">
            <Skeleton className="h-44" />
            <Skeleton className="h-44" />
          </div>
        ) : active.length === 0 ? (
          <Card>
            <CardContent>
              <Empty className="border py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BotIcon />
                  </EmptyMedia>
                  <EmptyTitle>No agents working</EmptyTitle>
                  <EmptyDescription>Start a new task to put them to work.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {active.map((task) => (
              <AgentCard key={task.id} task={task} now={now} />
            ))}
          </div>
        )}
      </section>

      {runners && up.length > 0 && (
        <Card className="gap-2 pb-0">
          <CardHeader>
            <CardTitle>
              Containers
              <span className="ml-2 font-normal text-muted-foreground">
                {up.length} of {runners.max}
              </span>
            </CardTitle>
            <CardAction>
              <Button asChild variant="ghost" size="xs" className="text-muted-foreground">
                <Link to="/containers">View all</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <RunnerTable runners={up} now={now} />
        </Card>
      )}

      {sandboxes.length > 0 && (
        <Card className="gap-2 pb-0">
          <CardHeader>
            <CardTitle>
              Containers
              <span className="ml-2 font-normal text-muted-foreground">
                {sandboxes.length} in {containers.data?.runtime}
              </span>
            </CardTitle>
            <CardAction>
              <Button asChild variant="ghost" size="xs" className="text-muted-foreground">
                <Link to="/containers">View all</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <SandboxList
            sandboxes={sandboxes}
            runtime={containers.data?.runtime ?? "the container runtime"}
            now={now}
          />
        </Card>
      )}

      {finished.length > 0 && (
        <Card className="gap-2">
          <CardHeader>
            <CardTitle>Recently finished</CardTitle>
            <CardAction>
              <Button asChild variant="ghost" size="xs" className="text-muted-foreground">
                <Link to="/tasks">View all</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <ul className="divide-y">
            {finished.map((task) => (
              <li key={task.id}>
                <Link
                  to={`/tasks/${task.id}`}
                  className="flex items-center gap-3 px-(--card-spacing) py-2.5 text-xs transition-colors hover:bg-muted/50"
                >
                  <StatusIcon status={task.status} className="size-4" />
                  <span className="sr-only">{STATUS[task.status].label}:</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
                  <span className="hidden truncate text-muted-foreground sm:block sm:max-w-48">
                    {!task.mine && `${task.requester?.displayName ?? "Someone"} · `}
                    {taskTarget(task)}
                  </span>
                  <span className="w-16 shrink-0 text-right text-muted-foreground tabular-nums">
                    {formatAge(task.finishedAt ?? task.updatedAt, now)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}

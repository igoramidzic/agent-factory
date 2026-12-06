import type { TaskDto } from "@af/core/api-contract";
import { BotIcon } from "lucide-react";
import { Link } from "react-router";
import { AgentCard } from "@/components/agent-card";
import { STATUS, StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { isActive, useRecentTasks } from "@/hooks/use-tasks";
import { errorMessage, formatAge, taskTarget } from "@/lib/format";
import { cn } from "@/lib/utils";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Tasks that need the person come first, then the ones being worked on, then the queue. */
const ORDER: Record<string, number> = { awaiting_input: 0, running: 1, queued: 2 };

function Tile({ status, value, note }: { status: TaskDto["status"]; value: number; note: string }) {
  const { label, icon: Icon, tone } = STATUS[status];
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Icon className={cn("size-3.5", tone)} />
        {label}
      </p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

export function FloorPage() {
  const tasks = useRecentTasks();
  const now = useNow();
  const all = tasks.data ?? [];
  const active = all
    .filter(isActive)
    .sort(
      (a, b) =>
        (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || a.createdAt.localeCompare(b.createdAt),
    );
  const count = (status: TaskDto["status"]) => all.filter((task) => task.status === status).length;
  const finishedToday = (status: TaskDto["status"]) =>
    all.filter(
      (task) =>
        task.status === status &&
        task.finishedAt &&
        now - new Date(task.finishedAt).getTime() < DAY_MS,
    ).length;
  const finished = all
    .filter((task) => !isActive(task))
    .sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt))
    .slice(0, 6);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold">Agents</h1>
        <p className="text-sm text-muted-foreground">
          Your tasks in progress and what each agent is doing, live.
        </p>
      </div>

      {tasks.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(tasks.error)}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile status="running" value={count("running")} note="tasks with an agent on them" />
        <Tile
          status="awaiting_input"
          value={count("awaiting_input")}
          note="waiting for your answer"
        />
        <Tile status="queued" value={count("queued")} note="waiting for a worker" />
        <Tile status="completed" value={finishedToday("completed")} note="in the last 24 hours" />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">In progress</h2>
        {tasks.isPending ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
          </div>
        ) : active.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-4 py-12 text-center">
            <BotIcon className="size-8 text-muted-foreground" />
            <p className="text-sm font-medium">No agents are working</p>
            <p className="text-sm text-muted-foreground">
              Start a task with New task and it shows up here.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {active.map((task) => (
              <AgentCard key={task.id} task={task} now={now} />
            ))}
          </div>
        )}
      </section>

      {finished.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Recently finished</CardTitle>
            <CardAction>
              <Link
                to="/tasks"
                className="text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                All tasks
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {finished.map((task) => (
                <li key={task.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <StatusBadge status={task.status} />
                  <Link
                    to={`/tasks/${task.id}`}
                    className="min-w-0 flex-1 truncate text-sm hover:underline"
                  >
                    {task.title}
                  </Link>
                  <span className="hidden text-xs text-muted-foreground sm:inline">
                    {taskTarget(task)}
                  </span>
                  <span className="w-16 text-right text-xs text-muted-foreground tabular-nums">
                    {formatAge(task.finishedAt ?? task.updatedAt, now)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

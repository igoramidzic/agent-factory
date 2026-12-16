import { ChevronDownIcon, ChevronUpIcon, UserIcon, UsersIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Page } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { TaskComposer } from "@/components/task-composer";
import { TaskRow } from "@/components/task-row";
import { AutomaticTasks, TaskSuggestions } from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useNow } from "@/hooks/use-now";
import { useAllTasks } from "@/hooks/use-tasks";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ACTIVE_STATUSES, isActive, taskList } from "@/lib/task-list";

const PREVIEW = 5;

function TaskGroup({ scope, search }: { scope: "mine" | "others"; search: string }) {
  const [expanded, setExpanded] = useState(false);
  const now = useNow(10_000);
  // Fetch active tasks separately so even an old task waiting for an answer stays visible.
  const active = useAllTasks(ACTIVE_STATUSES, scope);
  const finished = useAllTasks(["completed", "failed", "cancelled"], scope);
  const tasks = useMemo(
    () =>
      taskList(
        [...(active.data?.pages ?? []), ...(finished.data?.pages ?? [])].flatMap(
          (page) => page.tasks,
        ),
        search,
      ),
    [active.data, finished.data, search],
  );
  const next = active.hasNextPage ? active : finished;
  const { fetchNextPage } = next;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  if (active.isPending || finished.isPending) return null;

  const error = active.error ?? finished.error;
  const searching = Boolean(search.trim());
  const mine = scope === "mine";
  const OwnerIcon = mine ? UserIcon : UsersIcon;
  const preview = mine ? Math.max(PREVIEW, tasks.filter(isActive).length) : PREVIEW;
  const canExpand = !searching && (tasks.length > preview || next.hasNextPage);
  const visible = canExpand && !expanded ? tasks.slice(0, preview) : tasks;
  const more = !error && (expanded || searching) && (
    <LoadMore more={next.hasNextPage} loading={next.isFetchingNextPage} onLoad={loadMore} />
  );
  // Keep paging through older search results without showing an empty team section.
  if (!mine && !error && !tasks.length) return more;

  return (
    <section
      className="grid min-w-0 animate-reveal gap-2.5 motion-reduce:animate-none"
      aria-labelledby={scope}
    >
      <h2 id={scope} className="flex items-center gap-2 text-sm font-medium">
        <OwnerIcon className="size-4 text-muted-foreground" /> {mine ? "Mine" : "Everyone else"}
      </h2>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {visible.length ? (
        <Card className="gap-0 py-0">
          <ul id={`${scope}-tasks`} className="divide-y">
            {visible.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </ul>
          {canExpand && (
            <Button
              variant="ghost"
              className="h-10 border-t-border text-muted-foreground"
              aria-controls={`${scope}-tasks`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
              {expanded ? "Show less" : "Show more"}
            </Button>
          )}
        </Card>
      ) : (
        !error && (
          <p role="status" className="text-xs text-muted-foreground">
            {searching ? (next.hasNextPage ? "Searching…" : "No matches") : "No tasks yet"}
          </p>
        )
      )}
      {more}
    </section>
  );
}

export function TasksPage() {
  const [params] = useSearchParams();
  const search = params.get("q") ?? "";
  const { seesAllTasks } = useSession();

  return (
    <Page className="grid-cols-1">
      <h1 className="sr-only">Tasks</h1>
      <TaskComposer />
      <AutomaticTasks />
      <TaskSuggestions />
      <TaskGroup scope="mine" search={search} />
      {seesAllTasks && <TaskGroup scope="others" search={search} />}
    </Page>
  );
}

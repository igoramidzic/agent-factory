import { ChevronDownIcon, ChevronUpIcon, UsersIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { PracticeComposer } from "@/components/practice-composer";
import { TaskComposer } from "@/components/task-composer";
import { TaskRow } from "@/components/task-row";
import { TaskSuggestions } from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { TaskTour } from "@/hooks/use-task-tour";
import { useNow } from "@/hooks/use-now";
import { useAllTasks } from "@/hooks/use-tasks";
import { errorMessage } from "@/lib/format";
import { practiceTasks } from "@/lib/practice-task";
import { useSession } from "@/lib/session";
import { isActive, taskList } from "@/lib/task-list";
import { cn } from "@/lib/utils";

const PREVIEW = 5;

/** What the tour explains: a whole list of pretend work, so that nothing real comes and goes. */
function PracticeLists({ sentAt, leaving }: { sentAt: number; leaving: boolean }) {
  const now = useNow(10_000);
  const tasks = useMemo(() => practiceTasks(sentAt), [sentAt]);
  // Have the real one ready to take over.
  useAllTasks("mine");
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 gap-6 motion-safe:transition-opacity motion-safe:duration-500",
        leaving && "opacity-0",
      )}
    >
      <TaskSuggestions example />
      <section className="grid min-w-0 gap-2.5" aria-labelledby="mine" data-tour="tasks">
        <h2 id="mine" className="text-sm font-medium">
          Mine
        </h2>
        <Card className="gap-0 py-0">
          <ul className="divide-y">
            {tasks.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </ul>
        </Card>
      </section>
    </div>
  );
}

function TaskGroup({ scope, search }: { scope: "mine" | "others"; search: string }) {
  const [expanded, setExpanded] = useState(false);
  const now = useNow(10_000);
  const next = useAllTasks(scope);
  const tasks = useMemo(
    () =>
      taskList(
        next.data?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])]) ?? [],
        search,
      ),
    [next.data, search],
  );
  const { fetchNextPage } = next;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  if (next.isPending) return null;

  const error = next.error;
  const searching = Boolean(search.trim());
  const mine = scope === "mine";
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
        {!mine && <UsersIcon className="size-4 text-muted-foreground" />}
        {mine ? "Mine" : "Everyone else"}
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
  const tour = useOutletContext<TaskTour>();
  const touring = tour.step !== null;
  // A tour that ends here leaves just the composer, until the person comes back or reloads.
  const [toured, setToured] = useState(touring);
  if (touring && !toured) setToured(true);
  if (!touring && toured && search) setToured(false);

  if (!tour.shows("tasks"))
    return (
      <Page className="grid-cols-1 pt-[16svh]">
        <h1 className="sr-only">Tasks</h1>
        <PracticeComposer tour={tour} />
      </Page>
    );

  return (
    <Page className="grid-cols-1">
      <h1 className="sr-only">Tasks</h1>
      <TaskComposer guided={touring && !tour.finishing} />
      {touring ? (
        <PracticeLists sentAt={tour.startedAt} leaving={tour.finishing} />
      ) : toured ? null : (
        <>
          <TaskSuggestions />
          <TaskGroup scope="mine" search={search} />
          {seesAllTasks && <TaskGroup scope="others" search={search} />}
        </>
      )}
    </Page>
  );
}

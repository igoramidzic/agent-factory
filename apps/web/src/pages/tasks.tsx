import { UsersIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { PracticeComposer } from "@/components/practice-composer";
import { TaskComposer } from "@/components/task-composer";
import {
  SUGGESTION_PANEL_WIDTH,
  SuggestionPanel,
  type OpenSuggestion,
} from "@/components/suggestion-panel";
import { TaskRow } from "@/components/task-row";
import { TaskSplit } from "@/components/task-split";
import { TaskSuggestions } from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import type { TaskTour } from "@/hooks/use-task-tour";
import { useNow } from "@/hooks/use-now";
import { useAllTasks } from "@/hooks/use-tasks";
import { errorMessage } from "@/lib/format";
import { practiceTasks } from "@/lib/practice-task";
import { useSession } from "@/lib/session";
import { taskList } from "@/lib/task-list";
import { cn } from "@/lib/utils";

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

type Scope = "mine" | "others";
const NAMES: Record<Scope, string> = { mine: "Mine", others: "Everyone else" };

/** Chooses whose tasks the list shows. */
function ScopeSwitch({ scope }: { scope: Scope }) {
  const [, setParams] = useSearchParams();
  return (
    <div role="group" aria-label="Whose tasks" className="flex items-center gap-4">
      {(["mine", "others"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === scope}
          className="inline-flex cursor-pointer items-center gap-2 border-b-2 border-transparent pb-0.5 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:text-foreground"
          onClick={() =>
            setParams(
              (params) => {
                if (option === "others") params.set("tasks", "team");
                else params.delete("tasks");
                return params;
              },
              { replace: true },
            )
          }
        >
          {option === "others" && <UsersIcon aria-hidden="true" className="size-4" />}
          {NAMES[option]}
        </button>
      ))}
    </div>
  );
}

/** One person's tasks or everyone else's, the whole list: older ones arrive as it is scrolled. */
function TaskGroup({
  scope,
  search,
  choice = false,
}: {
  scope: Scope;
  search: string;
  /** Offer the other list in this one's place, once anyone else has a task to show. */
  choice?: boolean;
}) {
  const now = useNow(10_000);
  const next = useAllTasks(scope);
  const others = useAllTasks(choice ? "others" : scope).data;
  const switcher =
    choice && others?.pages.some((page) => page.tasks.length || page.olderActive?.length);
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
  const more = !error && (
    <LoadMore more={next.hasNextPage} loading={next.isFetchingNextPage} onLoad={loadMore} />
  );
  // Keep paging through older search results without showing an empty team section.
  if (!mine && !switcher && !error && !tasks.length) return more;

  return (
    <section
      className="grid min-w-0 animate-reveal gap-2.5 motion-reduce:animate-none"
      aria-labelledby={scope}
    >
      <h2
        id={scope}
        className={cn("flex items-center gap-2 text-sm font-medium", switcher && "sr-only")}
      >
        {!mine && <UsersIcon className="size-4 text-muted-foreground" />}
        {NAMES[scope]}
      </h2>
      {switcher && <ScopeSwitch scope={scope} />}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {tasks.length ? (
        <Card className="gap-0 py-0">
          <ul id={`${scope}-tasks`} className="divide-y">
            {tasks.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </ul>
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
  const [open, setOpen] = useState<OpenSuggestion>();
  const lists = !touring && !toured;

  if (!tour.shows("tasks"))
    return (
      <Page className="grid-cols-1 pt-[16svh]">
        <h1 className="sr-only">Tasks</h1>
        <PracticeComposer tour={tour} />
      </Page>
    );

  // A search looks through everyone's tasks at once. Otherwise one list at a time.
  const searching = Boolean(search.trim());
  const scope: Scope = seesAllTasks && params.get("tasks") === "team" ? "others" : "mine";
  return (
    <TaskSplit
      state={open && lists ? "open" : "closed"}
      width={SUGGESTION_PANEL_WIDTH}
      panel={<SuggestionPanel open={lists ? open : undefined} onOpen={setOpen} />}
    >
      <Page className="grid-cols-1">
        <h1 className="sr-only">Tasks</h1>
        <TaskComposer guided={touring && !tour.finishing} />
        {touring ? (
          <PracticeLists sentAt={tour.startedAt} leaving={tour.finishing} />
        ) : toured ? null : (
          <>
            <TaskSuggestions
              selected={open?.key}
              onOpen={(key, index) => setOpen({ key, index })}
            />
            {searching || !seesAllTasks ? (
              <>
                <TaskGroup scope="mine" search={search} />
                {seesAllTasks && <TaskGroup scope="others" search={search} />}
              </>
            ) : (
              <TaskGroup key={scope} scope={scope} search={search} choice />
            )}
          </>
        )}
      </Page>
    </TaskSplit>
  );
}

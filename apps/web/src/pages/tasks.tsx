import type { TaskDto } from "@af/core/api-contract";
import { UsersIcon } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { PracticeComposer } from "@/components/practice-composer";
import {
  SUGGESTION_PANEL_WIDTH,
  SuggestionPanel,
  type OpenSuggestion,
} from "@/components/suggestion-panel";
import {
  AnswerRows,
  LogRows,
  ResultRows,
  TaskSection,
  WorkingRows,
  groupTasks,
} from "@/components/task-board";
import { TaskComposer } from "@/components/task-composer";
import { TaskSplit } from "@/components/task-split";
import { TaskSuggestions } from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useFlip } from "@/hooks/use-flip";
import { useNow } from "@/hooks/use-now";
import type { TaskTour } from "@/hooks/use-task-tour";
import { useAllTasks } from "@/hooks/use-tasks";
import { errorMessage } from "@/lib/format";
import { practiceTasks } from "@/lib/practice-task";
import { markSeen, readSeenResults, type SeenResults } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import { taskList } from "@/lib/task-list";
import { cn } from "@/lib/utils";

type Scope = "mine" | "others";

/** Every task of one scope that has arrived so far, most pressing first. */
function useTaskList(scope: Scope, search = "") {
  const query = useAllTasks(scope);
  const tasks = useMemo(
    () =>
      taskList(
        query.data?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])]) ?? [],
        search,
      ),
    [query.data, search],
  );
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  return { query, tasks, loadMore };
}

function Older({ query, loadMore }: Pick<ReturnType<typeof useTaskList>, "query" | "loadMore">) {
  return query.error ? null : (
    <LoadMore more={query.hasNextPage} loading={query.isFetchingNextPage} onLoad={loadMore} />
  );
}

function LoadError({ error }: { error: unknown }) {
  return error ? (
    <Alert variant="destructive">
      <AlertDescription>{errorMessage(error)}</AlertDescription>
    </Alert>
  ) : null;
}

/**
 * The person's own tasks, in the order they matter: what waits on an answer, what is under
 * way, what finished since they last looked, and below the suggestions the log of the rest.
 * A task changes section the moment its status does. A result stays new until its task is
 * opened, and moves to the log the next time this screen is shown, never under the cursor.
 */
function YourTasks({
  tasks,
  seen,
  onSeen,
  onSeenAll,
  suggestions,
  empty,
}: {
  tasks: readonly TaskDto[];
  seen: SeenResults;
  onSeen: (tasks: readonly TaskDto[]) => void;
  onSeenAll: (tasks: readonly TaskDto[]) => void;
  suggestions: React.ReactNode;
  empty: boolean;
}) {
  const now = useNow(10_000);
  const { answer, working, results, earlier } = useMemo(
    () => groupTasks(tasks, seen),
    [tasks, seen],
  );
  return (
    <>
      {answer.length > 0 && (
        <TaskSection id="answer" title="Needs your answer" count={answer.length} urgent>
          <AnswerRows tasks={answer} now={now} />
        </TaskSection>
      )}
      {working.length > 0 && (
        <TaskSection id="working" title="Working" count={working.length}>
          <WorkingRows tasks={working} />
        </TaskSection>
      )}
      {results.length > 0 && (
        <TaskSection
          id="results"
          title="New results"
          count={results.length}
          aside={
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              title="Move these to Earlier"
              onClick={() => onSeenAll(results)}
            >
              Mark all as seen
            </Button>
          }
        >
          <ResultRows tasks={results} now={now} onSeen={(task) => onSeen([task])} />
        </TaskSection>
      )}
      {empty && (
        <p role="status" className="text-xs text-muted-foreground">
          No tasks yet. Describe a change above and an agent will get to work on it.
        </p>
      )}
      {suggestions}
      {earlier.length > 0 && (
        <TaskSection id="earlier" title="Earlier">
          <LogRows tasks={earlier} now={now} />
        </TaskSection>
      )}
    </>
  );
}

/** Everyone else's tasks, to look at: no news, no suggestions and nothing to press. */
function TeamTasks() {
  const now = useNow(10_000);
  const { query, tasks, loadMore } = useTaskList("others");
  const { answer, working, earlier } = useMemo(() => groupTasks(tasks), [tasks]);
  if (query.isPending) return null;
  return (
    <>
      <LoadError error={query.error} />
      {answer.length > 0 && (
        <TaskSection id="team-answer" title="Waiting for an answer" count={answer.length}>
          <WorkingRows tasks={answer} />
        </TaskSection>
      )}
      {working.length > 0 && (
        <TaskSection id="team-working" title="Working" count={working.length}>
          <WorkingRows tasks={working} />
        </TaskSection>
      )}
      {earlier.length > 0 && (
        <TaskSection id="team-finished" title="Finished">
          <LogRows tasks={earlier} now={now} />
        </TaskSection>
      )}
      {!tasks.length && !query.error && (
        <p role="status" className="text-xs text-muted-foreground">
          No one on your team has run a task yet.
        </p>
      )}
      <Older query={query} loadMore={loadMore} />
    </>
  );
}

/** One flat list of everything that matches, the person's own first. */
function SearchResults({ search, team }: { search: string; team: boolean }) {
  const now = useNow(10_000);
  const mine = useTaskList("mine", search);
  const others = useTaskList(team ? "others" : "mine", search);
  if (mine.query.isPending) return null;
  const tasks = team ? [...mine.tasks, ...others.tasks] : mine.tasks;
  const searching = mine.query.hasNextPage || (team && others.query.hasNextPage);
  return (
    <TaskSection id="results-for" title={`Results for “${search.trim()}”`} count={tasks.length}>
      <LoadError error={mine.query.error ?? (team ? others.query.error : null)} />
      {tasks.length ? (
        <LogRows tasks={tasks} now={now} />
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {searching ? "Searching…" : `No tasks match “${search.trim()}”.`}
        </p>
      )}
      {/* Older tasks are looked through as they arrive. */}
      <Older {...mine} />
      {team && <Older {...others} />}
    </TaskSection>
  );
}

/** Whose tasks the screen shows. Only where there is a team to look at, and it has any. */
function ScopeSwitch({ scope }: { scope: Scope }) {
  const [, setParams] = useSearchParams();
  const { tasks } = useTaskList("others");
  if (!tasks.length) return null;
  const working = tasks.filter((task) => task.status === "running").length;
  const options = [
    { scope: "mine", label: "Your tasks" },
    { scope: "others", label: working ? `Team · ${working} working` : "Team" },
  ] as const;
  return (
    <div role="group" aria-label="Whose tasks" className="flex items-center gap-5 border-b">
      {options.map((option) => (
        <button
          key={option.scope}
          type="button"
          aria-pressed={option.scope === scope}
          className="-mb-px inline-flex cursor-pointer items-center gap-2 border-b-2 border-transparent pb-2 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:text-foreground"
          onClick={() =>
            setParams(
              (params) => {
                if (option.scope === "others") params.set("tasks", "team");
                else params.delete("tasks");
                return params;
              },
              { replace: true },
            )
          }
        >
          {option.scope === "others" && <UsersIcon aria-hidden="true" className="size-4" />}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Everything under the composer, once the tour is out of the way. */
function Board({
  search,
  open,
  onOpen,
}: {
  search: string;
  open: OpenSuggestion | undefined;
  onOpen: (open: OpenSuggestion) => void;
}) {
  const [params] = useSearchParams();
  const { seesAllTasks, user } = useSession();
  const { query, tasks, loadMore } = useTaskList("mine");
  // What was seen when the screen was shown. Opening a result marks it for the next time.
  const [seen, setSeen] = useState(() => readSeenResults(user.id));
  const root = useRef<HTMLDivElement>(null);
  const searching = Boolean(search.trim());
  useFlip(root, !searching);
  if (query.isPending) return null;

  const scope: Scope = seesAllTasks && params.get("tasks") === "team" ? "others" : "mine";
  return (
    <div ref={root} className="grid min-w-0 animate-reveal gap-6 motion-reduce:animate-none">
      {seesAllTasks && !searching && <ScopeSwitch scope={scope} />}
      {searching ? (
        <SearchResults search={search} team={seesAllTasks} />
      ) : scope === "others" ? (
        <TeamTasks />
      ) : (
        <>
          <LoadError error={query.error} />
          <YourTasks
            tasks={tasks}
            seen={seen}
            onSeen={(tasks) => void markSeen(user.id, tasks)}
            onSeenAll={(tasks) => setSeen(markSeen(user.id, tasks))}
            empty={!tasks.length && !query.error}
            suggestions={
              <TaskSuggestions
                selected={open?.key}
                onOpen={(key, index) => onOpen({ key, index })}
              />
            }
          />
          <Older query={query} loadMore={loadMore} />
        </>
      )}
    </div>
  );
}

/** What the tour explains: a whole screen of pretend work, so that nothing real comes and goes. */
function PracticeBoard({ sentAt, leaving }: { sentAt: number; leaving: boolean }) {
  const tasks = useMemo(() => taskList(practiceTasks(sentAt), ""), [sentAt]);
  // Have the real one ready to take over.
  useAllTasks("mine");
  const seen = useMemo(() => ({ since: new Date(0).toISOString(), seen: {} }), []);
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 gap-6 motion-safe:transition-opacity motion-safe:duration-500",
        leaving && "opacity-0",
      )}
    >
      <div className="grid min-w-0 gap-6" data-tour="tasks">
        <YourTasks
          tasks={tasks}
          seen={seen}
          onSeen={() => {}}
          onSeenAll={() => {}}
          empty={false}
          suggestions={null}
        />
      </div>
      <TaskSuggestions example />
    </div>
  );
}

export function TasksPage() {
  const [params] = useSearchParams();
  const search = params.get("q") ?? "";
  const tour = useOutletContext<TaskTour>();
  const touring = tour.step !== null;
  // A tour that ends here leaves just the composer, until the person comes back or reloads.
  const [toured, setToured] = useState(touring);
  if (touring && !toured) setToured(true);
  if (!touring && toured && search) setToured(false);
  // The open merge request is in the address, so Back and Forward step through them.
  const [, setParams] = useSearchParams();
  const key = params.get("mr") ?? undefined;
  const [index, setIndex] = useState(0);
  const open = useMemo(() => (key ? { key, index } : undefined), [key, index]);
  const setOpen = useCallback(
    (next: OpenSuggestion | undefined, settled = false) => {
      if (next) setIndex(next.index);
      if (next?.key === key) return;
      setParams(
        (params) => {
          if (next) params.set("mr", next.key);
          else params.delete("mr");
          return params;
        },
        // One that went away leaves no entry to come back to.
        { replace: settled, preventScrollReset: true },
      );
    },
    [key, setParams],
  );
  const board = !touring && !toured;

  if (!tour.shows("tasks"))
    return (
      <Page className="grid-cols-1 pt-[16svh]">
        <h1 className="sr-only">Tasks</h1>
        <PracticeComposer tour={tour} />
      </Page>
    );

  return (
    <TaskSplit
      state={open && board ? "open" : "closed"}
      width={SUGGESTION_PANEL_WIDTH}
      panel={<SuggestionPanel open={board ? open : undefined} onOpen={setOpen} />}
    >
      <Page className="grid-cols-1">
        <h1 className="sr-only">Tasks</h1>
        <TaskComposer guided={touring && !tour.finishing} />
        {touring ? (
          <PracticeBoard sentAt={tour.startedAt} leaving={tour.finishing} />
        ) : (
          board && <Board search={search} open={open} onOpen={setOpen} />
        )}
      </Page>
    </TaskSplit>
  );
}

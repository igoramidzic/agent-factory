import {
  ChevronDownIcon,
  ChevronUpIcon,
  ListChecksIcon,
  SearchIcon,
  UserIcon,
  UsersIcon,
} from "lucide-react";
import { startTransition, useCallback, useMemo, useOptimistic, useState } from "react";
import { useSearchParams } from "react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { NeedsYouCount } from "@/components/needs-you-count";
import { STATUS } from "@/components/status-badge";
import { TaskComposer } from "@/components/task-composer";
import { TaskRow } from "@/components/task-row";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useNow } from "@/hooks/use-now";
import { useNeedsYouCount } from "@/hooks/use-task-notifications";
import { useAllTasks } from "@/hooks/use-tasks";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ACTIVE_STATUSES, taskList } from "@/lib/task-list";

const FILTERS = {
  all: {
    label: "All",
    icon: ListChecksIcon,
    statuses: ["completed", "failed", "cancelled"],
    empty: "No tasks yet",
  },
  active: {
    label: "Active",
    icon: STATUS.running.icon,
    statuses: ACTIVE_STATUSES,
    empty: "No active tasks",
  },
  input: {
    label: "Needs you",
    icon: STATUS.awaiting_input.icon,
    statuses: ["awaiting_input"],
    empty: "Nothing needs your input",
  },
  completed: {
    label: "Done",
    icon: STATUS.completed.icon,
    statuses: ["completed"],
    empty: "No completed tasks",
  },
  failed: {
    label: "Stopped",
    icon: STATUS.cancelled.icon,
    statuses: ["failed", "cancelled"],
    empty: "No failed or cancelled tasks",
  },
};
type Filter = keyof typeof FILTERS;
const PREVIEW = 5;

function TaskGroup({
  scope,
  filter,
  search,
  grouped,
}: {
  scope: "mine" | "others";
  filter: Filter;
  search: string;
  grouped: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const now = useNow(10_000);
  // Fetch active tasks separately so even an old task waiting for an answer stays visible.
  const all = filter === "all";
  const active = useAllTasks(ACTIVE_STATUSES, scope, all);
  const list = useAllTasks(FILTERS[filter].statuses, scope);
  const activeData = all ? active.data : undefined;
  const tasks = useMemo(
    () =>
      taskList(
        [...(activeData?.pages ?? []), ...(list.data?.pages ?? [])].flatMap((page) => page.tasks),
        search,
      ),
    [activeData, list.data, search],
  );
  const next = all && active.hasNextPage ? active : list;
  const { fetchNextPage } = next;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const loading = list.isPending || (all && active.isPending);
  const error = list.error ?? (all ? active.error : null);
  const searching = Boolean(search.trim());
  const canExpand = !searching && tasks.length > PREVIEW;
  const visible = canExpand && !expanded ? tasks.slice(0, PREVIEW) : tasks;
  const mine = scope === "mine";
  const OwnerIcon = mine ? UserIcon : UsersIcon;
  const EmptyIcon = searching ? SearchIcon : FILTERS[filter].icon;
  const empty = searching ? "No matches" : FILTERS[filter].empty;

  return (
    <section className="grid min-w-0 gap-2.5" aria-labelledby={grouped ? scope : undefined}>
      {grouped && (
        <h2 id={scope} className="flex items-center gap-2 text-sm font-medium">
          <OwnerIcon className="size-4 text-muted-foreground" /> {mine ? "Mine" : "Everyone else"}
        </h2>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {loading ? (
        <Skeleton role="status" aria-label="Loading tasks" className="h-20" />
      ) : visible.length ? (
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
        !error &&
        (next.hasNextPage ? (
          <p role="status" className="text-xs text-muted-foreground">
            Searching…
          </p>
        ) : grouped ? (
          <p className="text-xs text-muted-foreground">{empty}</p>
        ) : (
          <Card>
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <EmptyIcon />
                </EmptyMedia>
                <EmptyTitle>{empty}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          </Card>
        ))
      )}
      {!error && (expanded || searching) && (
        <LoadMore more={next.hasNextPage} loading={next.isFetchingNextPage} onLoad={loadMore} />
      )}
    </section>
  );
}

export function TasksPage() {
  const [params, setParams] = useSearchParams();
  const requestedFilter = params.get("filter") ?? "all";
  const filter = Object.hasOwn(FILTERS, requestedFilter) ? (requestedFilter as Filter) : "all";
  const [search, setSearch] = useOptimistic(params.get("q") ?? "");
  const { seesAllTasks } = useSession();
  const needsYouCount = useNeedsYouCount();
  const grouped = seesAllTasks && filter !== "input";
  const mineOnly = params.get("scope") === "mine";

  function updateParam(key: "filter" | "scope" | "q", value: string) {
    const next = new URLSearchParams(window.location.search);
    if ((next.get(key) ?? "") === value) return;
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === "q" });
  }

  return (
    <Page className="grid-cols-1">
      <PageHeader
        title="Tasks"
        className="sm:items-center"
        actions={
          <div className="relative w-full sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              aria-label="Search tasks"
              placeholder="Search tasks…"
              className="pl-8"
              value={search}
              onChange={(event) => {
                const value = event.target.value;
                startTransition(() => {
                  setSearch(value);
                  updateParam("q", value);
                });
              }}
            />
          </div>
        }
      />
      <TaskComposer />
      <Tabs
        value={filter}
        onValueChange={(value) => updateParam("filter", value === "all" ? "" : value)}
        className="-mt-2"
      >
        <TabsList
          aria-label="Filter tasks"
          variant="line"
          className="w-full justify-between gap-0 border-b px-0 sm:justify-start sm:gap-2"
        >
          {Object.entries(FILTERS).map(([key, { label, icon: Icon }]) => (
            <TabsTrigger key={key} value={key} className="flex-none px-0 sm:px-2 sm:first:pl-0">
              <Icon className="hidden sm:block" />
              {label}
              {key === "input" && <NeedsYouCount count={needsYouCount} />}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <TaskGroup
        key={`mine-${filter}`}
        scope="mine"
        filter={filter}
        search={search}
        grouped={grouped}
      />
      {grouped &&
        (mineOnly ? (
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={() => updateParam("scope", "")}
          >
            Show everyone else
          </Button>
        ) : (
          <TaskGroup
            key={`others-${filter}`}
            scope="others"
            filter={filter}
            search={search}
            grouped
          />
        ))}
    </Page>
  );
}

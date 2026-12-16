import type { TaskDto } from "@af/core/api-contract";
import { GitBranchIcon, GitPullRequestIcon, ListIcon, SearchIcon } from "lucide-react";
import { startTransition, useCallback, useMemo, useOptimistic } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { LoadMore } from "@/components/load-more";
import { NeedsYouCount } from "@/components/needs-you-count";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useNow } from "@/hooks/use-now";
import { useNeedsYouCount } from "@/hooks/use-task-notifications";
import { ACTIVE_STATUSES, useAllTasks } from "@/hooks/use-tasks";
import { errorMessage, formatAge, taskTarget } from "@/lib/format";
import { needsYou } from "@/lib/notify";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const FILTERS: Record<string, { label: string; statuses: readonly string[] }> = {
  all: { label: "All", statuses: [] },
  active: { label: "Active", statuses: ACTIVE_STATUSES },
  input: { label: "Needs you", statuses: ["awaiting_input"] },
  completed: { label: "Done", statuses: ["completed"] },
  failed: { label: "Failed", statuses: ["failed", "cancelled"] },
};

function Result({ task }: { task: TaskDto }) {
  const result = task.result;
  if (result?.kind === "pull_request") {
    return (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => event.stopPropagation()}
        className="inline-flex items-center gap-1 font-medium hover:underline"
      >
        <GitPullRequestIcon className="size-3.5" />#{result.number}
        {result.draft && <span className="font-normal text-muted-foreground">draft</span>}
      </a>
    );
  }
  if (result?.kind === "branch") {
    const label = (
      <>
        <GitBranchIcon className="size-3.5 shrink-0" />
        <span className="max-w-48 truncate font-mono text-xs">{result.branch}</span>
      </>
    );
    return result.url ? (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        title="Open a merge request for this branch"
        onClick={(event) => event.stopPropagation()}
        className="inline-flex items-center gap-1 hover:underline"
      >
        {label}
      </a>
    ) : (
      <span className="inline-flex items-center gap-1">{label}</span>
    );
  }
  if (result?.kind === "patch") return <span className="text-muted-foreground">Patch</span>;
  if (result?.kind === "no_changes")
    return <span className="text-muted-foreground">No changes</span>;
  return null;
}

export function TasksPage() {
  const [params, setParams] = useSearchParams();
  const requestedFilter = params.get("filter") ?? "all";
  const filter = Object.hasOwn(FILTERS, requestedFilter) ? requestedFilter : "all";
  const scope = params.get("scope") === "mine" ? "mine" : "everyone";
  // Keep the controlled input synchronous while the router transitions.
  const [search, setSearch] = useOptimistic(params.get("q") ?? "");
  const { seesAllTasks } = useSession();

  function updateParam(key: "filter" | "scope" | "q", value: string) {
    // Focus and click can both activate a tab before React commits the navigation.
    const next = new URLSearchParams(window.location.search);
    if ((next.get(key) ?? "") === value) return;
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === "q" });
  }

  // What needs "you" is only ever one's own.
  const query = useAllTasks(FILTERS[filter]!.statuses, filter === "input" ? "mine" : scope);
  const navigate = useNavigate();
  const now = useNow(10_000);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const needsYouCount = useNeedsYouCount();

  const tasks = useMemo(() => {
    // Pages are cut by creation time, so a task on the boundary can come twice.
    const seen = new Set<string>();
    const loaded = (query.data?.pages ?? [])
      .flatMap((page) => page.tasks)
      .filter((task) => {
        if (seen.has(task.id)) return false;
        seen.add(task.id);
        return true;
      });
    const needle = search.trim().toLowerCase();
    if (!needle) return loaded;
    return loaded.filter((task) =>
      [
        task.title,
        task.prompt,
        task.repo,
        task.tla,
        task.repoSlug,
        task.id,
        task.requester?.displayName,
      ].some((field) => field?.toLowerCase().includes(needle)),
    );
  }, [query.data, search]);

  // Nothing until the first tasks are in: then the page fades in whole.
  if (query.isPending) return null;

  return (
    <Page>
      <PageHeader
        title="Tasks"
        actions={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            {seesAllTasks && (
              <div role="group" aria-label="Whose tasks" className="flex shrink-0">
                {(["everyone", "mine"] as const).map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={scope === value ? "default" : "outline"}
                    aria-pressed={scope === value}
                    onClick={() => updateParam("scope", value === "everyone" ? "" : value)}
                  >
                    {value === "everyone" ? "Everyone" : "Mine"}
                  </Button>
                ))}
              </div>
            )}
            <div className="relative w-full sm:w-56">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Search tasks"
                placeholder="Search…"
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
          </div>
        }
      />

      <Tabs
        value={filter}
        onValueChange={(value) => updateParam("filter", value === "all" ? "" : value)}
        className="-mt-2"
      >
        <TabsList variant="line" className="w-full justify-start border-b px-0">
          {Object.entries(FILTERS).map(([key, { label }]) => (
            <TabsTrigger key={key} value={key} className="flex-none px-2 first:pl-0">
              {label}
              {key === "input" && <NeedsYouCount count={needsYouCount} />}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {query.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(query.error)}</AlertDescription>
        </Alert>
      )}

      {query.error && tasks.length === 0 ? null : tasks.length === 0 ? (
        <Card>
          <Empty className="py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ListIcon />
              </EmptyMedia>
              <EmptyTitle>{search.trim() ? "No matches" : "No tasks yet"}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </Card>
      ) : (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Task</TableHead>
                <TableHead className="w-32">Status</TableHead>
                <TableHead className="hidden w-28 sm:table-cell">Result</TableHead>
                <TableHead className="w-24 pr-4 text-right">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow
                  key={task.id}
                  tabIndex={0}
                  className={cn(
                    "cursor-pointer",
                    needsYou(task) && "bg-warning/10 shadow-[inset_3px_0_0_var(--warning)]",
                  )}
                  onClick={() => void navigate(`/tasks/${task.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void navigate(`/tasks/${task.id}`);
                  }}
                >
                  <TableCell className="w-full max-w-0 py-2.5 pl-4">
                    <span className="block truncate font-medium">{task.title}</span>
                    <span className="block truncate text-muted-foreground">
                      {!task.mine && `${task.requester?.displayName ?? "Someone"} · `}
                      {taskTarget(task) ?? "—"}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={task.status} />
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Result task={task} />
                  </TableCell>
                  <TableCell className="pr-4 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatAge(task.createdAt, now)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <LoadMore more={query.hasNextPage} loading={query.isFetchingNextPage} onLoad={loadMore} />
    </Page>
  );
}

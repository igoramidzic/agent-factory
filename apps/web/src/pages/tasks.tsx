import type { TaskDto } from "@af/core/api-contract";
import { ExternalLinkIcon, LoaderIcon, SearchIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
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
import { ACTIVE_STATUSES, useAllTasks } from "@/hooks/use-tasks";
import {
  errorMessage,
  formatAge,
  formatDuration,
  shortId,
  taskElapsedMs,
  taskTarget,
} from "@/lib/format";

const FILTERS: Record<string, { label: string; statuses: readonly string[] }> = {
  all: { label: "All", statuses: [] },
  active: { label: "In progress", statuses: ACTIVE_STATUSES },
  input: { label: "Needs you", statuses: ["awaiting_input"] },
  completed: { label: "Completed", statuses: ["completed"] },
  failed: { label: "Failed", statuses: ["failed"] },
  cancelled: { label: "Cancelled", statuses: ["cancelled"] },
};

function ResultCell({ task }: { task: TaskDto }) {
  const result = task.result;
  if (result?.kind === "pull_request") {
    return (
      <a
        href={result.url}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => event.stopPropagation()}
        className="inline-flex items-center gap-1 hover:underline"
      >
        PR #{result.number}
        {result.draft && " (draft)"}
        <ExternalLinkIcon className="size-3" />
      </a>
    );
  }
  if (result?.kind === "patch") return <span>Patch only</span>;
  if (result?.kind === "no_changes") return <span>No changes</span>;
  return <span className="text-muted-foreground">-</span>;
}

export function TasksPage() {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const query = useAllTasks(FILTERS[filter]!.statuses);
  const navigate = useNavigate();
  const now = useNow(10_000);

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
      [task.title, task.prompt, task.repo, task.tla, task.repoSlug, task.id].some((field) =>
        field?.toLowerCase().includes(needle),
      ),
    );
  }, [query.data, search]);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">Tasks</h1>
        <p className="text-sm text-muted-foreground">Every task you have started, newest first.</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={filter} onValueChange={setFilter}>
          <TabsList>
            {Object.entries(FILTERS).map(([key, { label }]) => (
              <TabsTrigger key={key} value={key}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative w-full sm:w-64">
          <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search the loaded tasks"
            placeholder="Search"
            className="pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      {query.error && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(query.error)}</AlertDescription>
        </Alert>
      )}

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-32">Status</TableHead>
              <TableHead>Task</TableHead>
              <TableHead>Repository</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead>Result</TableHead>
              <TableHead className="text-right">Worked</TableHead>
              <TableHead className="text-right">Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isPending &&
              [0, 1, 2, 3].map((row) => (
                <TableRow key={row}>
                  <TableCell colSpan={7}>
                    <Skeleton className="h-5" />
                  </TableCell>
                </TableRow>
              ))}
            {!query.isPending && tasks.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                  {search.trim() ? "No loaded task matches that search." : "No tasks here."}
                </TableCell>
              </TableRow>
            )}
            {tasks.map((task) => {
              const elapsed = taskElapsedMs(task, now);
              return (
                <TableRow
                  key={task.id}
                  tabIndex={0}
                  className="cursor-pointer"
                  onClick={() => void navigate(`/tasks/${task.id}`)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void navigate(`/tasks/${task.id}`);
                  }}
                >
                  <TableCell>
                    <StatusBadge status={task.status} />
                  </TableCell>
                  <TableCell className="max-w-0 w-full">
                    <span className="block truncate font-medium">{task.title}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {shortId(task.id)}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {taskTarget(task) ?? <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap capitalize">
                    {task.phase}
                    {task.reviewRounds > 0 && (
                      <span className="text-muted-foreground normal-case">
                        {" "}
                        · {task.reviewRounds} rounds
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <ResultCell task={task} />
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {elapsed === null ? "-" : formatDuration(elapsed)}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatAge(task.createdAt, now)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage && <LoaderIcon className="animate-spin" />}
          Load older tasks
        </Button>
      )}
    </div>
  );
}

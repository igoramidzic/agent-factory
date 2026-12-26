import type { TaskDto } from "@af/core/api-contract";
import {
  keepPreviousData,
  notifyManager,
  QueryClientContext,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TasksReady } from "@/hooks/use-task-updates";
import { useSession } from "@/lib/session";
import { isActive, taskList } from "@/lib/task-list";
import { LIST, PAGE_SIZE, pageRows, type TaskPage } from "@/lib/task-updates";

export { isActive };

export function useAllTasks() {
  const { client } = useSession();
  const enabled = useContext(TasksReady);
  return useInfiniteQuery({
    queryKey: LIST,
    enabled,
    queryFn: async ({ pageParam }): Promise<TaskPage> => {
      const page = await client.listTasks({
        limit: PAGE_SIZE,
        includeActivity: true,
        ...(pageParam ? { before: pageParam } : { includeActive: true }),
      });
      const last = page.tasks.at(-1);
      return {
        ...page,
        ...(last && page.tasks.length === PAGE_SIZE && { beforeNext: last.createdAt }),
      };
    },
    initialPageParam: "",
    getNextPageParam: (page) => page.beforeNext,
    staleTime: Infinity,
  });
}

/** The composer and notifications share the list's first page. */
export function useRecentTasks() {
  const first = useAllTasks().data?.pages[0];
  return useMemo(() => first && [...first.tasks, ...(first.olderActive ?? [])], [first]);
}

/**
 * The recent chats, or everything that matches what was typed, sub-agents included. Matches
 * among the recent chats show at once. The service finds the older ones.
 */
export function useTaskSearch(typed: string) {
  const { client } = useSession();
  const recent = useRecentTasks();
  const agents = useAllTasks().data?.pages[0]?.agents;
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed), 200);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useQuery({
    queryKey: ["task-search", search],
    queryFn: () => client.listTasks({ search, limit: 20 }),
    enabled: !!search,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const older = typed ? [...(agents ?? []), ...(found.data?.tasks ?? [])] : [];
  return {
    tasks: taskList([...(recent ?? []), ...older], typed),
    searching: !!typed && (search !== typed || found.isFetching),
    /** The service did not answer, or this browser is offline. */
    failed: !!typed && (found.isError || found.isPaused),
  };
}

/** Every row the list has loaded so far, sub-agents included. */
const listedRows = (cache: QueryClient) =>
  cache.getQueryData<InfiniteData<TaskPage>>(LIST)?.pages.flatMap(pageRows) ?? [];

/**
 * A chat's row in the list as already loaded, for what to expect before the chat itself
 * arrives. A sub-agent's row is found the same way.
 */
export function useListedTask(id: string) {
  const cache = useQueryClient();
  return listedRows(cache).find((task) => task.id === id);
}

/** Whether the list already holds sub-agents of this chat, before the chat itself arrives. */
export function useListedAgents(id: string): boolean {
  const cache = useQueryClient();
  return listedRows(cache).some((task) => task.agent?.parentId === id);
}

/**
 * A row of the list as it is now, kept current as updates arrive. It reads what is already
 * loaded and never asks the service, so it also works where no list was ever read.
 */
export function useLiveRow(id: string | undefined): TaskDto | undefined {
  const cache = useContext(QueryClientContext);
  const subscribe = useCallback(
    (changed: () => void) =>
      cache?.getQueryCache().subscribe(notifyManager.batchCalls(changed)) ?? (() => undefined),
    [cache],
  );
  const read = () =>
    cache && id !== undefined ? listedRows(cache).find((task) => task.id === id) : undefined;
  return useSyncExternalStore(subscribe, read, read);
}

/** A number for each row the list has held, so a change of any of them can be told. */
const rowStamps = new WeakMap<TaskDto, number>();
let stamps = 0;
function stamp(row: TaskDto | undefined): number {
  if (!row) return 0;
  if (!rowStamps.has(row)) rowStamps.set(row, ++stamps);
  return rowStamps.get(row)!;
}

/** Several rows of the list as they are now, like `useLiveRow` for each, in the order asked. */
export function useLiveRows(ids: readonly string[]): (TaskDto | undefined)[] {
  const cache = useContext(QueryClientContext);
  const subscribe = useCallback(
    (changed: () => void) =>
      cache?.getQueryCache().subscribe(notifyManager.batchCalls(changed)) ?? (() => undefined),
    [cache],
  );
  const key = ids.join();
  const rows = () => {
    const listed = cache && key ? listedRows(cache) : [];
    return ids.map((id) => listed.find((task) => task.id === id));
  };
  // The rows are read again on every render: this only says when one of them changed.
  const changed = () => rows().map(stamp).join();
  useSyncExternalStore(subscribe, changed, changed);
  return rows();
}

export function useTask(id: string) {
  const { client } = useSession();
  const enabled = useContext(TasksReady);
  return useQuery({
    queryKey: ["tasks", "detail", id],
    queryFn: () => client.getTask(id),
    enabled,
    staleTime: Infinity,
  });
}

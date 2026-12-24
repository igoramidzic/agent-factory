import type { TaskDto } from "@af/core/api-contract";
import {
  notifyManager,
  QueryClientContext,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { TasksReady } from "@/hooks/use-task-updates";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";
import { PAGE_SIZE, pageRows, type TaskPage } from "@/lib/task-updates";

export { isActive };

const LIST = ["tasks", "all", "mine"];

export function useAllTasks() {
  const { client } = useSession();
  const enabled = useContext(TasksReady);
  return useInfiniteQuery({
    queryKey: LIST,
    enabled,
    queryFn: async ({ pageParam }): Promise<TaskPage> => {
      const page = await client.listTasks({
        limit: PAGE_SIZE,
        scope: "mine",
        includeActivity: true,
        ...(pageParam ? { before: pageParam } : { includeActive: true }),
      });
      const last = page.tasks.at(-1);
      return {
        ...page,
        tasks: page.tasks.filter((task) => task.mine),
        ...(page.olderActive && { olderActive: page.olderActive.filter((task) => task.mine) }),
        ...(page.agents && { agents: page.agents.filter((task) => task.mine) }),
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

/** The sub-agents of the list's first page. They are found by searching, not listed as chats. */
export function useRecentAgents() {
  return useAllTasks().data?.pages[0]?.agents;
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

/**
 * Which of these chats are at work now: by the list's own row, or by the status given for
 * one the list does not hold.
 */
export function useActiveChats(
  chats: readonly { id: string; status: TaskDto["status"] | undefined }[],
): ReadonlySet<string> {
  const cache = useContext(QueryClientContext);
  const subscribe = useCallback(
    (changed: () => void) =>
      cache?.getQueryCache().subscribe(notifyManager.batchCalls(changed)) ?? (() => undefined),
    [cache],
  );
  // One string, so nothing is drawn again until the answer changes.
  const read = () => {
    const rows = new Map((cache ? listedRows(cache) : []).map((row) => [row.id, row.status]));
    return chats
      .filter(({ id, status }) => {
        const now = rows.get(id) ?? status;
        return now !== undefined && isActive({ status: now });
      })
      .map(({ id }) => id)
      .join(" ");
  };
  const active = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => new Set(active.split(" ").filter(Boolean)), [active]);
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

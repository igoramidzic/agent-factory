import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

export { isActive } from "@/lib/task-list";

const REFRESH_MS = 5000;

/** Watch personal tasks for notifications even when teammates are busy. */
export function useRecentTasks() {
  const { client } = useSession();
  return useQuery({
    queryKey: ["tasks", "recent"],
    queryFn: () => client.listTasks({ limit: 100, scope: "mine" }),
    refetchInterval: REFRESH_MS,
    select: (data) => data.tasks,
  });
}

const PAGE_SIZE = 50;

/** Every task, a page at a time, newest first. */
export function useAllTasks(statuses: readonly string[], scope: "mine" | "others", enabled = true) {
  const { client } = useSession();
  return useInfiniteQuery({
    queryKey: ["tasks", "all", scope, statuses.join(",")],
    queryFn: ({ pageParam }) =>
      client.listTasks({
        limit: PAGE_SIZE,
        scope,
        ...(statuses.length > 0 && { status: statuses }),
        ...(pageParam && { before: pageParam }),
      }),
    initialPageParam: "",
    getNextPageParam: (page) =>
      page.tasks.length < PAGE_SIZE ? undefined : page.tasks[page.tasks.length - 1]?.createdAt,
    refetchInterval: REFRESH_MS,
    enabled,
  });
}

export function useTask(id: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["tasks", "detail", id],
    queryFn: () => client.getTask(id),
    refetchInterval: REFRESH_MS,
  });
}

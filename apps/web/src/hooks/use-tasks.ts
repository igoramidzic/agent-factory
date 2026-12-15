import type { TaskDto } from "@af/core/api-contract";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

export const ACTIVE_STATUSES = ["queued", "running", "awaiting_input"] as const;

export function isActive(task: Pick<TaskDto, "status">): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(task.status);
}

const REFRESH_MS = 5000;

/** The newest tasks, everyone's where they can be seen, kept fresh: what the floor shows. */
export function useRecentTasks() {
  const { client } = useSession();
  return useQuery({
    queryKey: ["tasks", "recent"],
    queryFn: () => client.listTasks({ limit: 100, scope: "everyone" }),
    refetchInterval: REFRESH_MS,
    select: (data) => data.tasks,
  });
}

const PAGE_SIZE = 50;

/** Every task, a page at a time, newest first. */
export function useAllTasks(statuses: readonly string[], scope: "mine" | "everyone") {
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
    // Another tab or scope keeps the list in hand until its own arrives: never a blank.
    placeholderData: keepPreviousData,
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

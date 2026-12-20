import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import { TasksReady } from "@/hooks/use-task-updates";
import { useSession } from "@/lib/session";
import { PAGE_SIZE, type TaskPage } from "@/lib/task-updates";

export { isActive } from "@/lib/task-list";

export function useAllTasks() {
  const { client } = useSession();
  const enabled = useContext(TasksReady);
  return useInfiniteQuery({
    queryKey: ["tasks", "all", "mine"],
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

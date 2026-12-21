import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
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

/** A chat's row in the list as already loaded, for what to expect before the chat itself arrives. */
export function useListedTask(id: string) {
  const cache = useQueryClient();
  return cache
    .getQueryData<InfiniteData<TaskPage>>(["tasks", "all", "mine"])
    ?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])])
    .find((task) => task.id === id);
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

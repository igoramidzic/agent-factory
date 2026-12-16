import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMatch } from "react-router";
import { useSession } from "@/lib/session";

export { isActive } from "@/lib/task-list";

const REFRESH_MS = 5000;
const PAGE_SIZE = 100;

export function useAllTasks(scope: "mine" | "others", poll = scope === "others") {
  const { client } = useSession();
  // Outside the list, notifications should never poll expanded history.
  const onList = !!useMatch("/tasks");
  return useInfiniteQuery({
    queryKey: ["tasks", onList ? "all" : "recent", scope],
    queryFn: ({ pageParam }) =>
      client.listTasks({
        limit: PAGE_SIZE,
        scope,
        ...(pageParam ? { before: pageParam } : { includeActive: onList }),
      }),
    initialPageParam: "",
    getNextPageParam: (page) =>
      page.tasks.length < PAGE_SIZE ? undefined : page.tasks.at(-1)?.createdAt,
    staleTime: REFRESH_MS,
    refetchInterval: poll ? REFRESH_MS : false,
  });
}

/** The shell owns the personal polling timer. The composer shares its first page. */
export function useRecentTasks(poll = false) {
  return useAllTasks("mine", poll).data?.pages[0]?.tasks;
}

export function useTask(id: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["tasks", "detail", id],
    queryFn: () => client.getTask(id),
    refetchInterval: REFRESH_MS,
  });
}

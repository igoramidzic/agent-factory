import { ApiError } from "@af/client/browser";
import type { RunnerDto, TaskDto } from "@af/core/api-contract";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const REFRESH_MS = 4000;

/** The route answers 404 where tasks have no machines of their own. */
export const runnersUnavailable = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The machines tasks run on, where each task has its own, kept fresh. */
export function useRunners(enabled = true, poll = true) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["runners"],
    enabled,
    queryFn: () => client.listRunners(),
    retry: (failures, error) => !runnersUnavailable(error) && failures < 1,
    refetchInterval: (query) =>
      !poll || runnersUnavailable(query.state.error) ? false : REFRESH_MS,
    // As with the sandboxes: "not here" is asked once per page load.
    refetchOnMount: (query) => !runnersUnavailable(query.state.error),
    refetchOnWindowFocus: (query) => !runnersUnavailable(query.state.error),
    refetchOnReconnect: (query) => !runnersUnavailable(query.state.error),
  });
}

/** Up, or on its way. */
export const isUp = (runner: RunnerDto): boolean =>
  runner.state === "running" || runner.state === "starting";

/** The runner can be visible before the task's startup event arrives. */
export function useTaskStep(task: TaskDto | undefined, step: string | undefined) {
  const runners = useRunners(task?.status === "queued" && task.workflow !== "conversation").data
    ?.runners;
  if (
    task?.status === "queued" &&
    runners?.some((runner) => runner.task?.id === task.id && isUp(runner))
  ) {
    return "container";
  }
  return step;
}

/** One runner and its CPU and memory over time, kept fresh while it is up. */
export function useRunner(id: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["runners", id],
    queryFn: () => client.getRunner(id),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && failures < 1,
    refetchInterval: (query) => {
      const runner = query.state.data?.runner;
      return runner && isUp(runner) ? REFRESH_MS : false;
    },
  });
}

/** Every runner there has been, newest first, a page at a time, the first kept fresh. */
export function useRunnerHistory() {
  const { client } = useSession();
  return useInfiniteQuery({
    queryKey: ["runners", "history"],
    queryFn: ({ pageParam }) =>
      client.runnerHistory({ limit: 50, ...(pageParam && { cursor: pageParam }) }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: (failures, error) => !runnersUnavailable(error) && failures < 1,
    refetchInterval: (query) => (runnersUnavailable(query.state.error) ? false : 10_000),
  });
}

/** The runners that worked on one task, newest first, kept fresh while one is up. */
export function useTaskRunners(taskId: string, enabled: boolean, working: boolean) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["runners", "task", taskId],
    queryFn: () => client.runnerHistory({ task: taskId }),
    enabled,
    select: (data) => data.runners,
    retry: (failures, error) => !runnersUnavailable(error) && failures < 1,
    refetchInterval: (query) =>
      query.state.error
        ? false
        : query.state.data?.runners.some(isUp)
          ? REFRESH_MS
          : working
            ? 10_000
            : false,
  });
}

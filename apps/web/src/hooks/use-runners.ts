import { ApiError } from "@af/client/browser";
import type { RunnerDto } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const REFRESH_MS = 4000;

/** The route answers 404 where tasks have no machines of their own. */
export const runnersUnavailable = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The machines tasks run on, where each task has its own, kept fresh. */
export function useRunners() {
  const { client } = useSession();
  return useQuery({
    queryKey: ["runners"],
    queryFn: () => client.listRunners(),
    retry: (failures, error) => !runnersUnavailable(error) && failures < 1,
    refetchInterval: (query) => (runnersUnavailable(query.state.error) ? false : REFRESH_MS),
    // As with the sandboxes: "not here" is asked once per page load.
    refetchOnMount: (query) => !runnersUnavailable(query.state.error),
    refetchOnWindowFocus: (query) => !runnersUnavailable(query.state.error),
    refetchOnReconnect: (query) => !runnersUnavailable(query.state.error),
  });
}

/** Up, or on its way. */
export const isUp = (runner: RunnerDto): boolean =>
  runner.state === "running" || runner.state === "starting";

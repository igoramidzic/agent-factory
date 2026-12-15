import { ApiError } from "@af/client/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRunners } from "@/hooks/use-runners";
import { useSession } from "@/lib/session";

const REFRESH_MS = 4000;

/**
 * The API has no container list where the factory's sandboxes are not containers
 * it can see (a deployment on Fly Machines, say): the route then answers 404.
 */
export const containersUnavailable = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The factory's containers on the API's machine, kept fresh. */
export function useSandboxes() {
  const { client } = useSession();
  return useQuery({
    queryKey: ["sandboxes"],
    queryFn: () => client.listSandboxes(),
    retry: (failures, error) => !containersUnavailable(error) && failures < 1,
    refetchInterval: (query) => (containersUnavailable(query.state.error) ? false : REFRESH_MS),
    // "Not here" is asked once per page load, not again on every visit and focus.
    refetchOnMount: (query) => !containersUnavailable(query.state.error),
    refetchOnWindowFocus: (query) => !containersUnavailable(query.state.error),
    refetchOnReconnect: (query) => !containersUnavailable(query.state.error),
  });
}

/** Whether this factory has containers to show. False until the API has said so. */
export function useContainersAvailable(): boolean {
  const sandboxes = useSandboxes().data !== undefined;
  const runners = useRunners().data !== undefined;
  return sandboxes || runners;
}

/** Kill a container. A task still running in it is cancelled. */
export function useKillSandbox() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => client.removeSandbox(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["sandboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}

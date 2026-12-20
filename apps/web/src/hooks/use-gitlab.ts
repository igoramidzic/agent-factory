import { ApiError } from "@af/client/browser";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

/** The API has no GitLab page where the factory is not a local one: the route answers 404. */
export const gitlabUnavailable = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The factory's GitLab connection, and the projects its token can reach that match `search`. */
export function useGitLab(search = "", enabled = true) {
  const { client, gitlabAvailable } = useSession();
  return useQuery({
    enabled: enabled && gitlabAvailable !== false,
    queryKey: ["gitlab", search],
    queryFn: () => client.gitlabStatus(search ? { search } : {}),
    retry: false,
    staleTime: 15_000,
    // Typing in the search box keeps the old rows up until the new ones arrive.
    placeholderData: keepPreviousData,
    refetchOnMount: (query) => !gitlabUnavailable(query.state.error),
    refetchOnWindowFocus: (query) => !gitlabUnavailable(query.state.error),
    refetchOnReconnect: (query) => !gitlabUnavailable(query.state.error),
  });
}

import type { ChatRepository, TaskDetailDto } from "@af/core/api-contract";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { taskChangesKey } from "@/hooks/use-changes";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

function useBranchPage({ tla, repo }: ChatRepository, search: string, enabled: boolean) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: ["repository-branches", user.id, tla, repo, search],
    queryFn: () => client.repositoryBranches({ tla, repo, ...(search && { search }) }),
    // Only from one search to the next: another repository has other branches.
    placeholderData: search ? keepPreviousData : undefined,
    retry: false,
    staleTime: 60_000,
    enabled,
  });
}

/** What the repository's default branch is called, asked only where the catalog does not say. */
export const useDefaultBranch = (ref: ChatRepository, enabled: boolean) =>
  useBranchPage(ref, "", enabled).data?.default;

/** The branches whose names contain `search`. The code host is asked only for ones not listed yet. */
export function useBranches(ref: ChatRepository, search: string) {
  const wanted = search.trim();
  const [settled, settle] = useState(wanted);
  useEffect(() => {
    const timer = setTimeout(() => settle(wanted), 200);
    return () => clearTimeout(timer);
  }, [wanted]);
  const first = useBranchPage(ref, "", true);
  const partial = !!first.data?.more;
  const found = useBranchPage(ref, settled, partial && !!settled);
  const page = partial && settled ? found : first;
  const needle = wanted.toLowerCase();
  return {
    default: first.data?.default,
    branches: page.data?.branches.filter((name) => name.toLowerCase().includes(needle)) ?? [],
    more: !!page.data?.more,
    /** Without a search there are more than fit in view. */
    long: (first.data?.branches.length ?? 0) > 8,
    loading: page.isPending || (partial && !!wanted && (settled !== wanted || page.isFetching)),
    failed: page.isError,
    retry: () => void page.refetch(),
  };
}

/** Moves one of a chat's repositories to another branch, before the chat changes anything there. */
export function useSwitchBranch(task: TaskDetailDto | undefined) {
  const { client } = useSession();
  const cache = useQueryClient();
  const id = task?.id ?? "";
  return useMutation({
    retry: false,
    mutationFn: ({ index, branch }: { index: number; branch: string }) =>
      client.setChatRepositories(id, {
        version: task?.chat?.scopeVersion ?? 0,
        repositories: (task?.chat?.repositories ?? []).map(({ tla, repo }, i) => ({
          tla,
          repo,
          ...(i === index && { baseBranch: branch }),
        })),
      }),
    onSuccess: (task) => {
      applyTaskChange(cache, { kind: "upsert", task });
      void cache.invalidateQueries({ queryKey: taskChangesKey(id) });
    },
    // Another tab may have changed the chat.
    onError: () => cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
  });
}

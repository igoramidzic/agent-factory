import type { Artifact, DocumentKind, ListArtifactsResponse } from "@af/core/api-contract";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useSession } from "@/lib/session";

const LISTS = ["artifacts"] as const;

/** What the agents of all your chats wrote, the latest first, read again on every visit. */
export function useArtifacts(filter: { kind?: DocumentKind | undefined; search: string }) {
  const { client } = useSession();
  const { kind, search } = filter;
  const query = useInfiniteQuery({
    queryKey: [...LISTS, kind ?? "all", search],
    queryFn: ({ pageParam }) =>
      client.artifacts({
        kind,
        ...(search && { search }),
        ...(pageParam && { cursor: pageParam }),
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // What was found before stays in view while the next arrives.
    placeholderData: keepPreviousData,
  });
  const { data } = query;
  const artifacts = useMemo(() => {
    // One written again between two pages is on both.
    const unique = new Map<string, Artifact>();
    for (const artifact of data?.pages.flatMap((page) => page.artifacts) ?? [])
      if (!unique.has(artifact.id)) unique.set(artifact.id, artifact);
    return data && [...unique.values()];
  }, [data]);
  return { ...query, artifacts };
}

/** One of them, shown at once as the list had it. */
export function useArtifact(id: string) {
  const { client } = useSession();
  const cache = useQueryClient();
  return useQuery({
    queryKey: ["artifact", id],
    queryFn: () => client.artifact(id),
    placeholderData: () =>
      cache
        .getQueriesData<InfiniteData<ListArtifactsResponse>>({ queryKey: LISTS })
        .flatMap(([, data]) => data?.pages.flatMap((page) => page.artifacts) ?? [])
        .find((artifact) => artifact.id === id),
  });
}

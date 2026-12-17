import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { homeGroup, shortRepoPath } from "@/lib/format";
import { useSession } from "@/lib/session";

/** For `RepoLabelContext`: leaves out the top-level group that every catalog repository shares. */
export function useHomeRepoLabel(): (path: string) => string {
  const { client } = useSession();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
  });
  const home = useMemo(
    () => homeGroup(catalog.data?.tlas.flatMap((tla) => tla.repos.map((repo) => repo.slug)) ?? []),
    [catalog.data],
  );
  return useCallback((path: string) => shortRepoPath(path, home), [home]);
}

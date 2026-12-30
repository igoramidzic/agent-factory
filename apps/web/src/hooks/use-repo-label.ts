import { useCallback, useMemo } from "react";
import { homeGroup, shortRepoPath } from "@/lib/format";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";

/** For `RepoLabelContext`: leaves out the top-level group that every catalog repository shares. */
export function useHomeRepoLabel(): (path: string) => string {
  const catalog = useWorkspaceCatalog();
  const home = useMemo(
    () => homeGroup(catalog.data?.tlas.flatMap((tla) => tla.repos.map((repo) => repo.slug)) ?? []),
    [catalog.data],
  );
  return useCallback((path: string) => shortRepoPath(path, home), [home]);
}

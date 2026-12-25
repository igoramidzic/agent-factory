import type { CatalogResponse, TaskDto } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { projectChoices, projectsAvailable } from "@/lib/projects";
import { useSession } from "@/lib/session";

export const projectsKey = (user: string) => ["projects", user] as const;

/** The sidebar, composer and chats share a single list per account. */
export function useProjectList(enabled: boolean) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: projectsKey(user.id),
    queryFn: () => client.projects(),
    enabled,
    staleTime: 30000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
}

/**
 * The project a chat belongs to. Its name is known before the list arrives when the chat was
 * launched with the project's settings, and for someone else's chat that is all there is.
 */
export function useTaskProject(task: TaskDto | undefined) {
  const catalog = useWorkspaceCatalog(true);
  const id = task?.projectId;
  const list = useProjectList(!!id && projectsAvailable(catalog.data));
  const project = id ? list.data?.find((entry) => entry.id === id) : undefined;
  const launched = task?.environment;
  const named = task?.mine ? !!id && launched?.id === id && !list.data : !!launched;
  return {
    catalog: catalog.data,
    project,
    name: project?.name ?? (named ? launched?.name : undefined),
    /** Whether the project may still turn up. */
    loading: !!id && (catalog.isPending || list.isLoading),
  };
}

/** Choosing a project on the new chat page, and making one there. */
export function useProjects(
  catalog: CatalogResponse | undefined,
  enabled: boolean,
  selection: string | undefined,
) {
  const [params, setParams] = useSearchParams();
  const [picking, setPicking] = useState(false);
  const creating = enabled && params.get("projects") === "new";
  const list = useProjectList(enabled && (picking || creating || !!selection));
  const selected = list.data?.find((item) => item.id === selection);
  // The saved choice can't be used until the list arrives.
  const checking = !!selection && list.isPending;
  function checkSelection() {
    if (!selection) return null;
    if (!enabled) return "Projects are unavailable here.";
    if (checking || !catalog) return null;
    if (selected)
      return projectChoices(selected, catalog).every((repo) => repo.slug)
        ? null
        : "A repository in this project is unavailable. Edit the project or choose another.";
    if (list.error) return "Could not check your project. Open the picker to retry.";
    return "This project no longer exists. Choose another project.";
  }
  function setCreating(open: boolean) {
    setPicking(false);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (open) next.set("projects", "new");
        else next.delete("projects");
        return next;
      },
      { replace: true },
    );
  }
  return {
    creating,
    setCreating,
    picking: picking && !creating,
    setPicking,
    list,
    selected,
    checking,
    problem: checkSelection(),
  };
}

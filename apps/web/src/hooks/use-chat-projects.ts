import { useQuery } from "@tanstack/react-query";
import { useMatch, useSearchParams } from "react-router";
import { useSession } from "@/lib/session";

export const projectKey = (user: string) => ["chat-projects", user] as const;

function useWorkspaceCatalog(enabled: boolean) {
  const { client } = useSession();
  return useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
    enabled,
  });
}

/** Keep the corner clear wherever the composer sits at the bottom. */
export function useNewChatPage() {
  const home = useMatch("/tasks");
  const [params] = useSearchParams();
  const candidate = !!home && !params.get("q")?.trim() && !params.has("mr") && !params.has("tasks");
  const catalog = useWorkspaceCatalog(candidate);
  if (!candidate) return false;
  return catalog.isPending ? undefined : catalog.data?.chatWorkspace === true;
}

export function useChatProjects(enabled = true) {
  const { client, user } = useSession();
  const catalog = useWorkspaceCatalog(enabled);
  const available = enabled && catalog.data?.chatWorkspace === true;
  const projects = useQuery({
    queryKey: projectKey(user.id),
    queryFn: () => client.chatProjects(),
    enabled: available,
    staleTime: 30_000,
    refetchOnWindowFocus: "always",
  });
  return { available, projects };
}

export function useProjectParam() {
  const [search, setSearch] = useSearchParams();
  function choose(id: string | null) {
    setSearch(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("project", id);
        else next.delete("project");
        return next;
      },
      { replace: true },
    );
  }
  return { selected: search.get("project"), choose };
}

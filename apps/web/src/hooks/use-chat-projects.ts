import { useQuery } from "@tanstack/react-query";
import { useMatch, useSearchParams } from "react-router";
import { useSession } from "@/lib/session";

export const projectKey = (user: string) => ["chat-projects", user] as const;

function useWorkspaceAvailable(enabled: boolean) {
  const { client } = useSession();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
    enabled,
  });
  return enabled && catalog.data?.chatWorkspace === true;
}

/** Keep the corner clear wherever the composer sits at the bottom. */
export function useNewChatPage() {
  const home = useMatch("/tasks");
  const [params] = useSearchParams();
  const available = useWorkspaceAvailable(!!home);
  return available && !params.get("q")?.trim() && !params.has("mr") && !params.has("tasks");
}

export function useChatProjects(enabled = true) {
  const { client, user } = useSession();
  const available = useWorkspaceAvailable(enabled);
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

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { useSession } from "@/lib/session";

export const projectKey = (user: string) => ["chat-projects", user] as const;

export function useChatProjects(enabled = true) {
  const { client, user } = useSession();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
    enabled,
  });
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

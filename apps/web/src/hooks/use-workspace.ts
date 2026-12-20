import { useQuery } from "@tanstack/react-query";
import { useMatch, useSearchParams } from "react-router";
import { useSession } from "@/lib/session";

export function useWorkspaceCatalog(enabled: boolean) {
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

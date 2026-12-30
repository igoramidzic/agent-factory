import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

/** Where the query cache keeps the repositories and what can be done with them. */
export const CATALOG = ["catalog"];

export function useWorkspaceCatalog(enabled = true) {
  const { client } = useSession();
  return useQuery({
    queryKey: CATALOG,
    queryFn: () => client.catalog(),
    staleTime: 60_000,
    enabled,
  });
}

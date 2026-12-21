import { useQuery } from "@tanstack/react-query";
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

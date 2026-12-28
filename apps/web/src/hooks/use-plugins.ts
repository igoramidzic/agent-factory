import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

export const pluginsKey = (user: string) => ["plugins", user] as const;

export function usePlugins(enabled = true, refetchOnMount: boolean | "always" = true) {
  const { client, user } = useSession();
  return useQuery({
    queryKey: pluginsKey(user.id),
    queryFn: () => client.plugins(),
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchOnMount,
    refetchOnWindowFocus: "always",
  });
}

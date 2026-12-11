import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const REFRESH_MS = 4000;

/** The factory's containers on this machine, kept fresh. */
export function useSandboxes() {
  const { client } = useSession();
  return useQuery({
    queryKey: ["sandboxes"],
    queryFn: () => client.listSandboxes(),
    refetchInterval: REFRESH_MS,
  });
}

/** Kill a container. A task still running in it is cancelled. */
export function useKillSandbox() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => client.removeSandbox(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["sandboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}

import type { AgentFactoryClient } from "@af/client/browser";
import type { MemoriesDto } from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

export const memoriesKey = (user: string) => ["memories", user] as const;

/** Read when something shows them, never with a chat: its events only name them. */
export function useMemories() {
  const { client, user } = useSession();
  return useQuery({
    queryKey: memoriesKey(user.id),
    queryFn: () => client.memories(),
    retry: false,
    // A chat may have changed them since.
    staleTime: 0,
    refetchOnWindowFocus: "always",
  });
}

/** Changes memories in one of the ways the client can. Each answers with the list it leaves. */
export function useMemoryMutation<Input, Result extends MemoriesDto>(
  run: (client: AgentFactoryClient, input: Input) => Promise<Result>,
) {
  const { client, user } = useSession();
  const cache = useQueryClient();
  const queryKey = memoriesKey(user.id);
  return useMutation({
    mutationFn: (input: Input) => run(client, input),
    // A list read before the change must not arrive after it.
    onMutate: () => cache.cancelQueries({ queryKey }),
    onSuccess: ({ enabled, memories }) =>
      cache.setQueryData<MemoriesDto>(queryKey, { enabled, memories }),
    onError: () => cache.invalidateQueries({ queryKey }),
  });
}

import type { AgentFactoryClient } from "@af/client/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const shareKey = (id: string) => ["chat-share", id] as const;

/** Whether the chat is shared, and what sharing it shows. Read each time the dialog opens. */
export function useChatShare(id: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: shareKey(id),
    queryFn: () => client.chatShare(id),
    staleTime: 0,
    gcTime: 0,
    // Only what the chat held when the dialog opened gets shared, never a later answer.
    refetchOnWindowFocus: false,
  });
}

/** Shares through the end of a turn, moves an existing link on to it, or stops with null. */
export function useSetChatShare(id: string) {
  const { client } = useSession();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (through: number | null): ReturnType<AgentFactoryClient["chatShare"]> =>
      through === null ? client.stopSharingChat(id) : client.shareChat(id, { through }),
    onSuccess: (state) => cache.setQueryData(shareKey(id), state),
    onError: () => cache.invalidateQueries({ queryKey: shareKey(id) }),
  });
}

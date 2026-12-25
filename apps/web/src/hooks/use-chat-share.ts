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
    // What is previewed is what gets shared, so it never changes while it is being read.
    refetchOnWindowFocus: false,
  });
}

/** Turns sharing on, moves it on to what was previewed, or turns it off with null. */
export function useSetChatShare(id: string) {
  const { client } = useSession();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (through: number | null): ReturnType<AgentFactoryClient["chatShare"]> =>
      through === null ? client.stopSharingChat(id) : client.shareChat(id, { through }),
    onSuccess: (state) => cache.setQueryData(shareKey(id), state),
  });
}

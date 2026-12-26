import type { ChatRequestDto, TaskDto } from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useSession } from "@/lib/session";

const checking = ({ state, checks }: ChatRequestDto) =>
  state === "open" && (checks === "running" || checks === "pending");

/**
 * The pull and merge requests each chat opened or pushed to, by the chat's ID. They change on
 * their host without a word to the app, so they are asked for again now and then, and as soon
 * as a chat finishes something, which may have been a push.
 */
export function useChatRequests(tasks: readonly TaskDto[]): ReadonlyMap<string, ChatRequestDto[]> {
  const { client, user } = useSession();
  const { data, refetch } = useQuery({
    queryKey: ["chat-requests", user.id],
    queryFn: () => client.chatRequests(),
    refetchInterval: ({ state }) => (state.data?.requests.some(checking) ? 20_000 : 60_000),
    refetchOnWindowFocus: true,
    retry: false,
  });
  const finished = tasks.reduce(
    (latest, { finishedAt }) => (finishedAt && finishedAt > latest ? finishedAt : latest),
    "",
  );
  // The list's own arrival is no news: the first read is already on its way.
  const seen = useRef("");
  useEffect(() => {
    if (seen.current && finished > seen.current) void refetch();
    seen.current = finished;
  }, [finished, refetch]);
  return useMemo(() => {
    const byChat = new Map<string, ChatRequestDto[]>();
    for (const request of data?.requests ?? [])
      byChat.set(request.chatId, [...(byChat.get(request.chatId) ?? []), request]);
    return byChat;
  }, [data]);
}

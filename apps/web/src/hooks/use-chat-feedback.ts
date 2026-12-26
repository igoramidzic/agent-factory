import type { ChatFeedback, SaveFeedbackInput } from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

const feedbackKey = (id: string) => ["chat-feedback", id] as const;

/** What the person thought of a chat and its responses. */
export function useChatFeedback(id: string, enabled = true) {
  const { client } = useSession();
  return useQuery({
    queryKey: feedbackKey(id),
    queryFn: () => client.chatFeedback(id),
    enabled,
    staleTime: 60_000,
  });
}

/** The same, once it has been given. */
function given(
  { feedback }: ChatFeedback,
  { seq, rating, reasons = [], details = "" }: SaveFeedbackInput,
): ChatFeedback {
  const others = feedback.filter((one) => one.seq !== seq);
  return { feedback: rating ? [...others, { seq, rating, reasons, details }] : others };
}

/** Rates a response or the chat, or takes that back. It shows at once, and goes again if it fails. */
export function useSaveFeedback(id: string) {
  const { client } = useSession();
  const cache = useQueryClient();
  const queryKey = feedbackKey(id);
  return useMutation({
    mutationKey: queryKey,
    // One at a time, so that a rating cannot arrive after the details that followed it.
    scope: { id: queryKey.join() },
    mutationFn: (input: SaveFeedbackInput) => client.saveFeedback(id, input),
    onMutate: async (input) => {
      await cache.cancelQueries({ queryKey });
      const before = cache.getQueryData<ChatFeedback>(queryKey) ?? { feedback: [] };
      cache.setQueryData(queryKey, given(before, input));
      return before.feedback.find((one) => one.seq === input.seq);
    },
    onError: (_, { seq }, before) =>
      cache.setQueryData<ChatFeedback>(
        queryKey,
        (now) => now && given(now, before ?? { seq, rating: null }),
      ),
    onSuccess: (saved) => {
      // What is still on its way shows already.
      if (cache.isMutating({ mutationKey: queryKey }) === 1) cache.setQueryData(queryKey, saved);
    },
  });
}

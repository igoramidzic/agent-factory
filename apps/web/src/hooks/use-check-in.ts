import type { FeedbackRating, TaskDetailDto } from "@af/core/api-contract";
import { useEffect, useEffectEvent, useState } from "react";
import { useChatFeedback, useSaveFeedback } from "@/hooks/use-chat-feedback";
import { track } from "@/lib/analytics";
import { isCheckInDue, isQuiet, keepQuiet, QUIET_MS } from "@/lib/check-in";
import { whenInFront } from "@/lib/in-front";
import { notice } from "@/lib/notice";
import { useSession } from "@/lib/session";
import type { TimelineItem } from "@/lib/timeline";

/** Lets the answer be seen first. */
const SETTLE_MS = 2500;

export type CheckIn = NonNullable<ReturnType<typeof useCheckIn>>;

/**
 * Now and then asks how a longer chat is going, once an answer is there. The question goes with
 * the next message, and a chat that has any feedback already is not asked about.
 */
export function useCheckIn({
  id,
  task,
  items,
  occupied,
}: {
  id: string;
  task: TaskDetailDto | undefined;
  items: readonly TimelineItem[];
  /** The person is in the middle of something, such as writing a message. */
  occupied: boolean;
}) {
  const { user } = useSession();
  /** The turn after which it was asked. Null once it was put away. */
  const [asked, setAsked] = useState<number | null>();
  const [telling, setTelling] = useState(false);
  const due = asked === undefined && !!task && !occupied && isCheckInDue(task, items);
  const { data } = useChatFeedback(id, due || !!asked);
  const save = useSaveFeedback(id);
  const wanted = due && data?.feedback.length === 0;
  const ask = useEffectEvent(() => {
    if (isQuiet(user.id) || !keepQuiet(user.id, QUIET_MS.shown)) return;
    setAsked(task!.turns);
    track("Feedback Requested", { chat_id: id });
  });
  useEffect(() => {
    if (!wanted) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => (stop = whenInFront(ask)), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [wanted]);

  const over = task?.status !== "completed" || task.turns !== asked;
  if (!asked || (over && !telling)) return undefined;
  return {
    rating: data?.feedback.find(({ seq }) => seq === null)?.rating,
    /** They are saying more about their rating. */
    telling,
    tellMore: () => setTelling(true),
    rate: (rating: FeedbackRating) => {
      keepQuiet(user.id, QUIET_MS.answered);
      save.mutate({ seq: null, rating }, { onError: notice.failure });
    },
    dismiss: () => {
      // Saying thanks can be put away without having to say no.
      if (!data?.feedback.length) {
        keepQuiet(user.id, QUIET_MS.dismissed);
        track("Feedback Request Dismissed", { chat_id: id });
      }
      setAsked(null);
    },
  };
}

import { CHAT_STATE_LABEL, type ChatState } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

/** Gray and fading in and out while there is work under way. */
const BUSY_DOT = "bg-muted-foreground motion-safe:animate-breathe";
/** Blue, since the default themes' `primary` is only black or white. */
export const UNREAD_DOT = "bg-blue-500 dark:bg-info";
/** Like `info`, the light themes darken `warning` for text, too dull for a dot. */
const QUESTION_DOT = "bg-yellow-500 dark:bg-warning";
/** Only states worth a glance get a dot. A finished chat that has been read shows nothing. */
const DOT: Partial<Record<ChatState, string>> = {
  working: BUSY_DOT,
  queued: BUSY_DOT,
  "new-result": UNREAD_DOT,
  "needs-you": QUESTION_DOT,
  "plan-ready": QUESTION_DOT,
  "new-failure": "bg-negative",
  failed: "bg-negative",
};

export function ChatMark({ state, className }: { state: ChatState; className?: string }) {
  const dot = DOT[state];
  if (!dot) return null;
  return (
    <span
      aria-hidden="true"
      title={CHAT_STATE_LABEL[state]}
      className={cn("grid size-3.5 shrink-0 place-items-center", className)}
    >
      <span
        data-slot="chat-dot"
        className={cn("size-1.75 rounded-full motion-safe:transition-colors", dot)}
      />
    </span>
  );
}

/** A dot that is also read out after the name it stands beside. */
export function GroupMark({
  state,
  className,
}: {
  state: ChatState | undefined;
  className?: string;
}) {
  if (!state) return null;
  return (
    <>
      <span className="sr-only">, {CHAT_STATE_LABEL[state]}</span>
      <ChatMark state={state} className={className} />
    </>
  );
}

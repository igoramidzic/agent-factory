import {
  feedbackLimits,
  feedbackReasons,
  type FeedbackRating,
  type FeedbackReason,
} from "@af/core/api-contract";
import { CheckIcon, PlusIcon, ThumbsDownIcon, ThumbsUpIcon, Undo2Icon, XIcon } from "lucide-react";
import { createContext, useContext, useId, useRef, useState } from "react";
import { suggestionKeys } from "@/components/next-step";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import type { CheckIn } from "@/hooks/use-check-in";
import { useChatFeedback, useSaveFeedback } from "@/hooks/use-chat-feedback";
import { errorMessage } from "@/lib/format";
import { notice } from "@/lib/notice";

/** The chat whose responses can be rated. Unset, as in a demo, nothing offers to. */
export const RatedChat = createContext<string | undefined>(undefined);

const THUMB_UP =
  "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88";
const THUMB_DOWN =
  "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88";

/** Lucide's thumbs as one square icon: up in front, and down behind it with a gap between them. */
function ThumbsIcon({ className }: { className?: string }) {
  const behind = useId();
  const front = "scale(.68)";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      // As heavy as the copy icon beside it, once scaled.
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <mask id={behind} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <path d="M0 0h24v24H0z" fill="white" stroke="none" />
        <path d={THUMB_UP} transform={front} fill="black" stroke="black" strokeWidth="5" />
      </mask>
      <g mask={`url(#${behind})`}>
        <g transform="translate(7.68 7.68) scale(.68)">
          <path d={THUMB_DOWN} />
          <path d="M17 14V2" />
        </g>
      </g>
      <g transform={front}>
        <path d={THUMB_UP} />
        <path d="M7 10v12" />
      </g>
    </svg>
  );
}

const RESPONSE_RATINGS = [
  { rating: "good", label: "Good response", icon: ThumbsUpIcon },
  { rating: "bad", label: "Bad response", icon: ThumbsDownIcon },
] as const;

/** Rates what the agent said, under it. `seq` is the event that ended the response. */
export function RateResponse({ seq }: { seq: number }) {
  const chat = useContext(RatedChat);
  return chat ? <ResponseRating chat={chat} seq={seq} /> : null;
}

function ResponseRating({ chat, seq }: { chat: string; seq: number }) {
  const { data } = useChatFeedback(chat);
  const save = useSaveFeedback(chat);
  const trigger = useRef<HTMLButtonElement>(null);
  const [sharing, setSharing] = useState<FeedbackRating>();
  const rated = data?.feedback.find((one) => one.seq === seq)?.rating;
  const current = RESPONSE_RATINGS.find(({ rating }) => rating === rated);
  const rate = (rating: FeedbackRating | null) =>
    save.mutate({ seq, rating }, { onError: notice.failure });
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon-xs"
            title={current?.label ?? "Rate response"}
            aria-label={current ? `Rated: ${current.label}` : "Rate response"}
            className="text-muted-foreground"
          >
            {current ? (
              <current.icon className="size-4 fill-current" />
            ) : (
              <ThumbsIcon className="size-4.5" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="w-auto"
          onCloseAutoFocus={(event) => {
            // The dialog has the focus by now.
            if (sharing) event.preventDefault();
          }}
        >
          {RESPONSE_RATINGS.map(({ rating, label, icon: Thumb }) => (
            <DropdownMenuItem
              key={rating}
              onSelect={() => {
                // That alone is feedback. The dialog only adds to it.
                if (rating !== rated) rate(rating);
                setSharing(rating);
              }}
            >
              <Thumb className={rating === rated ? "fill-current" : undefined} /> {label}
            </DropdownMenuItem>
          ))}
          {rated && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => rate(null)}>
                <Undo2Icon /> Remove feedback
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {sharing && (
        <ShareFeedback
          chat={chat}
          seq={seq}
          rating={sharing}
          onClose={() => setSharing(undefined)}
          onClosed={() => trigger.current?.focus()}
        />
      )}
    </>
  );
}

const REASONS: Record<FeedbackRating, Record<FeedbackReason, string>> = {
  good: {
    task: "Solved my task",
    instructions: "Followed my instructions",
    quality: "Good code or output",
    speed: "Fast and efficient",
    autonomy: "Useful autonomy",
    other: "Other",
  },
  fine: {
    task: "Solving my task",
    instructions: "Following instructions",
    quality: "Code or output quality",
    speed: "Speed",
    autonomy: "Autonomy",
    other: "Other",
  },
  bad: {
    task: "Didn’t solve my task",
    instructions: "Ignored my instructions",
    quality: "Poor code or output",
    speed: "Slow or inefficient",
    autonomy: "Too much or too little autonomy",
    other: "Other",
  },
};

const QUESTIONS: Record<FeedbackRating, string> = {
  good: "What went well?",
  fine: "What could be better?",
  bad: "What went wrong?",
};

/** More about a rating that has been given already. Closing it leaves the rating as it is. */
export function ShareFeedback({
  chat,
  seq,
  rating,
  onClose,
  onClosed,
}: {
  chat: string;
  /** Null: about the chat so far. */
  seq: number | null;
  rating: FeedbackRating;
  onClose: () => void;
  /** Where the focus goes after it. */
  onClosed?: () => void;
}) {
  const { data } = useChatFeedback(chat);
  const save = useSaveFeedback(chat);
  // What was said with the same rating before can be added to. Another rating starts over.
  const [before] = useState(() =>
    data?.feedback.find((one) => one.seq === seq && one.rating === rating),
  );
  const [reasons, setReasons] = useState<readonly FeedbackReason[]>(before?.reasons ?? []);
  const [details, setDetails] = useState(before?.details ?? "");
  const said = reasons.length > 0 || !!details.trim();
  /** What was said before can be emptied. */
  const cleared = !!before && (before.reasons.length > 0 || !!before.details);
  const ready = !save.isPending && (said || cleared);
  function submit() {
    if (!ready) return;
    save.mutate(
      { seq, rating, reasons: [...reasons], details },
      {
        onSuccess: () => {
          notice.success("Thanks for the feedback");
          onClose();
        },
      },
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // From anywhere in the dialog, also a reason that Enter alone would switch.
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          if (!event.repeat && !event.nativeEvent.isComposing) submit();
        }}
        className="sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed?.();
        }}
      >
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Share feedback</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div role="group" aria-label={QUESTIONS[rating]} className="flex flex-wrap gap-2">
              {feedbackReasons.map((reason) => {
                const chosen = reasons.includes(reason);
                const Mark = chosen ? CheckIcon : PlusIcon;
                return (
                  <Button
                    key={reason}
                    type="button"
                    variant="outline"
                    aria-pressed={chosen}
                    className="font-normal aria-pressed:border-foreground aria-pressed:bg-muted"
                    onClick={() =>
                      setReasons(
                        chosen ? reasons.filter((one) => one !== reason) : [...reasons, reason],
                      )
                    }
                  >
                    <Mark data-icon="inline-start" className="size-3.5" />
                    {REASONS[rating][reason]}
                  </Button>
                );
              })}
            </div>
            <Textarea
              aria-label="Details"
              placeholder="Share details (optional)"
              className="min-h-24"
              maxLength={feedbackLimits.details}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
            />
            <DialogDescription>
              The people who run Boxes can read this. Your messages in the chat are not included.
            </DialogDescription>
            {save.error && (
              <p role="alert" className="text-destructive">
                {errorMessage(save.error)}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="submit"
              disabled={!ready}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              title={`Submit (${suggestionKeys()})`}
            >
              Submit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const CHAT_RATINGS = [
  { rating: "bad", label: "Bad" },
  { rating: "fine", label: "Fine" },
  { rating: "good", label: "Good" },
] as const;

/** Asks how the chat is going, on top of the message box. */
export function SessionCheckIn({ checkIn }: { checkIn: CheckIn }) {
  return (
    <div
      role="group"
      aria-label="Session feedback"
      className="flex min-w-0 animate-reveal flex-wrap items-center gap-x-1 bg-[color-mix(in_srgb,var(--card)_97%,black)] py-1 pr-1.5 pl-3 text-sm dark:bg-[color-mix(in_srgb,var(--muted)_88%,black)]"
    >
      <p role="status" className="mr-2 text-muted-foreground">
        {checkIn.rating ? "Thanks!" : "How is Boxes doing so far this session?"}
      </p>
      {checkIn.rating ? (
        <Button type="button" size="sm" variant="ghost" onClick={checkIn.tellMore}>
          Tell us more
        </Button>
      ) : (
        CHAT_RATINGS.map(({ rating, label }) => (
          <Button
            key={rating}
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => checkIn.rate(rating)}
          >
            {label}
          </Button>
        ))
      )}
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="ml-auto text-muted-foreground"
        aria-label="Dismiss session feedback"
        title="Dismiss"
        onClick={checkIn.dismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}

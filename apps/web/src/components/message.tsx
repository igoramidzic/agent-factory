import { CopyIcon } from "lucide-react";
import { Children, type ReactNode } from "react";
import { SentFiles } from "@/components/chat-files";
import { RateResponse } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { CopiedMarkdown, copyFormatted } from "@/lib/copy-message";
import { formatClock } from "@/lib/format";
import type { MessageFiles } from "@/lib/timeline";
import { cn } from "@/lib/utils";

/** Shown while its message is hovered or holds the focus, and always where nothing can hover. */
const ON_HOVER =
  "opacity-0 transition-opacity group-hover/message:opacity-100 group-has-focus-visible/message:opacity-100 [@media(hover:none)]:opacity-100";

function CopyMessage({ copy, className }: { copy: ReactNode; className?: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title="Copy message"
      aria-label="Copy message"
      className={cn("text-muted-foreground", className)}
      onClick={() => void copyFormatted(copy, "Message")}
    >
      <CopyIcon className="size-3.5" />
    </Button>
  );
}

function MessageTime({ at, className }: { at: string; className?: string }) {
  return (
    <time
      dateTime={at}
      className={cn("font-mono text-[0.6875rem] text-muted-foreground", className)}
    >
      {formatClock(at).slice(0, 5)}
    </time>
  );
}

/** Under what the agent said. Needs a `group/message` around the message. */
export function ReplyFooter({
  at,
  text,
  seq,
}: {
  at: string;
  text: string;
  /** The event that ended the response, which can then be rated. */
  seq?: number;
}) {
  return (
    <div className="flex h-6 items-center gap-1">
      <CopyMessage copy={<CopiedMarkdown text={text} />} className="-ml-1.5" />
      {seq !== undefined && <RateResponse seq={seq} />}
      <MessageTime at={at} className={ON_HOVER} />
    </div>
  );
}

/** In a sub-agent's chat: who wrote what the agent of the chat that started it sent. */
export const FROM_MAIN_CHAT = "From the main chat";

export function RequesterMessage({
  at,
  copy,
  requester,
  files,
  children,
  answer = false,
  seq,
}: {
  at: string;
  /** What copying the message gives. */
  copy: ReactNode;
  /** Who wrote it, when not the reader. */
  requester: string | undefined;
  files?: MessageFiles;
  /** Nothing when only files were sent. */
  children: ReactNode;
  answer?: boolean;
  /** Its event, so that a search can open the chat at it. 0 is what started the chat. */
  seq?: number;
}) {
  return (
    <div
      data-message={seq}
      className="group/message relative ml-auto grid w-fit max-w-[90%] grid-cols-1 gap-1.5 pt-3 sm:max-w-[80%]"
    >
      {/* The reader's own messages are plain from their side of the chat. */}
      <div
        className={requester ? "text-right text-xs font-medium text-muted-foreground" : "sr-only"}
      >
        {requester ?? "You"}
        {answer && " answered"}
      </div>
      {files && <SentFiles {...files} />}
      {Children.toArray(children).length > 0 && (
        <div className="max-w-full justify-self-end border bg-card px-3 py-2 text-[0.9375rem]/relaxed shadow-xs">
          {children}
        </div>
      )}
      {/* Faded as one, so the time and the button arrive together. */}
      <div className={cn("flex h-6 items-center justify-end gap-1", ON_HOVER)}>
        <MessageTime at={at} />
        {copy && <CopyMessage copy={copy} className="-mr-1.5" />}
      </div>
    </div>
  );
}

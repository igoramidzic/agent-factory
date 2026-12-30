import type { SharedMessage } from "@af/core/api-contract";
import { Markdown } from "@/components/markdown";
import { Request } from "@/components/task-view";
import { RequesterMessage } from "@/components/message";
import { CopiedMarkdown } from "@/lib/copy-message";
import { counted } from "@/lib/format";

/** A chat as others see it: what was asked and what was answered, and nothing to act on. */
export function SharedMessages({
  messages,
  sharedBy,
}: {
  messages: readonly SharedMessage[];
  sharedBy: string;
}) {
  return (
    <ol aria-label="Messages" className="grid min-w-0 grid-cols-1 gap-3 wrap-anywhere">
      {messages.map((message) => (
        <li key={message.seq} className="grid min-w-0 grid-cols-1">
          {message.role === "requester" ? (
            <RequesterMessage
              at={message.at}
              requester={sharedBy}
              copy={message.text && <CopiedMarkdown text={message.text} />}
            >
              {message.text && <Request text={message.text} />}
              {message.files && (
                <p className="text-xs text-muted-foreground">
                  {counted(message.files, "file")} not shared
                </p>
              )}
            </RequesterMessage>
          ) : message.role === "assistant" ? (
            <Markdown text={message.text} className="text-[0.9375rem]/relaxed" />
          ) : (
            <p className="text-xs text-muted-foreground">This ended without a finished answer.</p>
          )}
        </li>
      ))}
    </ol>
  );
}

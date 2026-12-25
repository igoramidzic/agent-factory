import { ApiError } from "@af/client/browser";
import { useQuery } from "@tanstack/react-query";
import { LinkIcon } from "lucide-react";
import { Link, useParams } from "react-router";
import { SharedMessages } from "@/components/shared-messages";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { useNow } from "@/hooks/use-now";
import { errorMessage, formatDay } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

/** Someone's chat, read-only, for whoever has the link. */
export function SharedChatPage() {
  const { token = "" } = useParams();
  const { client } = useSession();
  const now = useNow();
  const chat = useQuery({
    queryKey: ["shared-chat", token],
    queryFn: () => client.sharedChat(token),
    // It can be turned off at any time, so a copy is never kept.
    staleTime: 0,
    gcTime: 0,
  });
  if (chat.error instanceof ApiError && chat.error.status === 404)
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LinkIcon />
          </EmptyMedia>
          <EmptyTitle>This chat isn’t shared</EmptyTitle>
          <EmptyDescription>
            Sharing was turned off, or the link is incomplete. Ask whoever sent it for a new one.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  if (!chat.data)
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-6 text-xs md:px-6">
        {chat.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {errorMessage(chat.error)}
              <Button variant="outline" size="sm" onClick={() => void chat.refetch()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="text-muted-foreground">
            Loading chat…
          </p>
        )}
      </div>
    );
  const { title, sharedBy, sharedAt, chatId, messages } = chat.data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header
        className={cn(
          "flex min-h-12 shrink-0 items-center gap-3 border-b border-input px-4 py-1.5 md:px-5",
          // Clear of the button that brings a closed sidebar back.
          "lg:group-data-[sidebar=collapsed]/workspace:pl-12",
        )}
      >
        <div className="min-w-0 flex-1">
          <h1 title={title} className="truncate text-sm font-medium tracking-tight">
            {title}
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            Shared by {chatId ? "you" : sharedBy} · {formatDay(sharedAt, now)} · Read-only
          </p>
        </div>
        {chatId && (
          <Button asChild variant="outline" size="sm">
            <Link to={"/c/" + chatId}>Open your chat</Link>
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-3xl px-4 pt-4 pb-8 md:px-6">
          <SharedMessages messages={messages} sharedBy={sharedBy} />
        </div>
      </div>
    </div>
  );
}

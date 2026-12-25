import type { ChatShare } from "@af/core/api-contract";
import { CopyIcon } from "lucide-react";
import { SharedMessages } from "@/components/shared-messages";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useChatShare, useSetChatShare } from "@/hooks/use-chat-share";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { API_BASE_URL, useSession } from "@/lib/session";

/** Turns a read-only link to the chat on and off, and shows what others see through it. */
export function ShareChat({ id, onClose }: { id: string; onClose: () => void }) {
  const state = useChatShare(id);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85dvh] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Share chat</DialogTitle>
          <DialogDescription>
            A read-only copy of your messages and the answers. Files, changes, commands and other
            activity are left out.
          </DialogDescription>
        </DialogHeader>
        {state.data ? (
          <Sharing id={id} state={state.data} />
        ) : state.error ? (
          <div className="flex items-center justify-between gap-3">
            <p role="alert" className="text-destructive">
              {errorMessage(state.error)}
            </p>
            <Button variant="outline" size="sm" onClick={() => void state.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="text-muted-foreground">
            Loading…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Sharing({ id, state: { share, preview } }: { id: string; state: ChatShare }) {
  const { user } = useSession();
  const change = useSetChatShare(id);
  const link = share && window.location.origin + API_BASE_URL + "/s/" + share.token;
  if (!share && !preview)
    return <p className="text-muted-foreground">You can share this chat after its first answer.</p>;
  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-6">
        <div className="grid gap-0.5">
          <label htmlFor="share-chat" className="font-medium">
            Anyone signed in with the link can view
          </label>
          <p id="share-chat-hint" className="text-muted-foreground">
            They can’t reply. New messages stay private until you update the copy.
          </p>
        </div>
        <Switch
          id="share-chat"
          aria-describedby="share-chat-hint"
          checked={!!share}
          disabled={change.isPending || (!share && !preview)}
          onCheckedChange={(on) => change.mutate(on ? preview!.through : null)}
        />
      </div>
      {link && (
        <div className="flex gap-2">
          <Input
            readOnly
            aria-label="Link to the shared chat"
            value={link}
            onFocus={(event) => event.target.select()}
          />
          <Button onClick={() => void copyText(link, "Link")}>
            <CopyIcon data-icon="inline-start" /> Copy link
          </Button>
        </div>
      )}
      {share?.outdated && preview && (
        <div className="flex items-center justify-between gap-3 border p-2">
          <p>The chat has changed since you shared it.</p>
          <Button
            variant="outline"
            size="sm"
            disabled={change.isPending}
            onClick={() => change.mutate(preview.through)}
          >
            Update shared copy
          </Button>
        </div>
      )}
      {change.error && (
        <p role="alert" className="text-destructive">
          {errorMessage(change.error)}
        </p>
      )}
      {preview && (
        <section aria-label="Preview" className="flex min-h-0 flex-col gap-2">
          <div>
            <h3 className="font-medium">
              {share?.outdated ? "What others will see after an update" : "What others see"}
            </h3>
            <p className="text-muted-foreground">
              Answers can quote code or data that not everyone here may see. Check before sharing.
            </p>
          </div>
          {/* Focusable, so it can be scrolled from the keyboard. */}
          <div
            tabIndex={0}
            role="group"
            aria-label="Shared messages"
            className="min-h-32 overflow-y-auto overscroll-contain border bg-background p-3 text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <p className="text-sm font-medium">{preview.title}</p>
            <SharedMessages messages={preview.messages} sharedBy={user.displayName} />
          </div>
        </section>
      )}
    </div>
  );
}

import type { ChatShare } from "@af/core/api-contract";
import {
  CheckIcon,
  ShieldCheckIcon,
  SquareArrowOutUpRightIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useChatShare, useSetChatShare } from "@/hooks/use-chat-share";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/format";
import { API_BASE_URL } from "@/lib/session";

/** Makes a chat private, or readable by anyone signed in who has its link. */
export function ShareChat({ id, onClose }: { id: string; onClose: () => void }) {
  const state = useChatShare(id);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="grid-cols-1 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share chat</DialogTitle>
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
  const change = useSetChatShare(id);
  const link = share && window.location.origin + API_BASE_URL + "/s/" + share.token;
  return (
    <>
      <ShareAccess
        shared={!!share}
        disabled={change.isPending}
        unavailable={!share && !preview}
        onChange={(shared) => change.mutate(shared ? preview!.through : null)}
      />
      {link && (
        <>
          <div className="flex items-start gap-3 bg-amber-500/10 p-3">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-500" />
            <p>
              Your messages and the answers so far are visible. They can include code from
              repositories the reader can’t open.
            </p>
          </div>
          <InputGroup className="h-9 border-transparent bg-muted">
            <InputGroupInput
              readOnly
              aria-label="Link to the shared chat"
              className="text-ellipsis"
              value={link}
              onFocus={(event) => event.target.select()}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                variant="default"
                className="px-2"
                onClick={() => void copyText(link, "Link")}
              >
                Copy link
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </>
      )}
      {share?.outdated && preview && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground">The chat has changed since you shared it.</p>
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
    </>
  );
}

/** Buttons rather than radios: moving through them with the arrow keys must not share a chat. */
export function ShareAccess({
  shared,
  disabled = false,
  unavailable = false,
  onChange,
}: {
  shared: boolean;
  disabled?: boolean;
  /** There is nothing to share yet. */
  unavailable?: boolean;
  onChange: (shared: boolean) => void;
}) {
  const options = [
    { value: false, label: "Private", hint: "Only you have access", icon: ShieldCheckIcon },
    {
      value: true,
      label: "Public",
      hint: unavailable
        ? "Available after the first answer"
        : "Anyone signed in with the link can view",
      icon: SquareArrowOutUpRightIcon,
    },
  ];
  return (
    <div role="group" aria-label="Who can view" className="grid gap-1">
      {options.map(({ value, label, hint, icon: Icon }) => (
        <button
          key={label}
          type="button"
          aria-pressed={shared === value}
          disabled={disabled || (value && unavailable)}
          onClick={() => shared !== value && onChange(value)}
          className="flex items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none aria-pressed:bg-accent"
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          <span className="grid min-w-0 flex-1">
            <span className="text-sm font-medium">{label}</span>
            <span className="text-muted-foreground">{hint}</span>
          </span>
          {shared === value && <CheckIcon aria-hidden className="size-4 shrink-0" />}
        </button>
      ))}
    </div>
  );
}

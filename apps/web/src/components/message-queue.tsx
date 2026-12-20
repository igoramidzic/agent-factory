import type { QueuedMessageAction } from "@af/core/api-contract";
import { ListPlusIcon, ListEndIcon, CornerDownRightIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

const actionStyle =
  "hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10 focus-visible:bg-foreground/10";

export function QueueButton({
  onQueue,
  disabled,
  primary = false,
}: {
  onQueue: () => void;
  disabled: boolean;
  primary?: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={primary ? "default" : "ghost"}
      className={primary ? undefined : actionStyle}
      disabled={disabled}
      onClick={onQueue}
      title={
        primary
          ? "Queue for the next turn (Enter)"
          : "Queue for the next turn (⌘ Enter or Ctrl Enter)"
      }
    >
      <ListPlusIcon />
      Queue{" "}
      <kbd aria-hidden="true" className="text-xs opacity-75">
        {primary ? "↵" : "⌘↵"}
      </kbd>
    </Button>
  );
}

export function MessageQueue({
  messages,
  onAction,
  busy,
  waiting,
}: {
  messages: { seq: number; text: string }[];
  onAction: (input: QueuedMessageAction) => void;
  busy?: boolean;
  waiting?: boolean;
}) {
  return (
    <ol
      aria-label="Queued messages"
      aria-live="polite"
      className="max-h-32 overflow-y-auto bg-[color-mix(in_srgb,var(--card)_97%,black)] px-1.5 py-1 dark:bg-[color-mix(in_srgb,var(--muted)_88%,black)]"
    >
      {messages.map(({ seq, text }) => (
        <li key={seq} className="flex min-w-0 items-center gap-2 pl-1.5">
          <ListEndIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm" title={text}>
            {text}
          </span>
          <div className="flex items-center text-muted-foreground">
            {!waiting && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={actionStyle}
                disabled={busy}
                title="Send now"
                aria-label={`Steer with ${text}`}
                onClick={() => onAction({ seq, action: "steer" })}
              >
                <CornerDownRightIcon />
                Steer
              </Button>
            )}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className={actionStyle}
              disabled={busy}
              title="Remove from queue"
              aria-label={`Remove from queue: ${text}`}
              onClick={() => onAction({ seq, action: "remove" })}
            >
              <XIcon />
            </Button>
          </div>
        </li>
      ))}
    </ol>
  );
}

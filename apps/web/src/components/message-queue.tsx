import type { FileScope } from "@/hooks/use-file-suggestions";
import type { QueuedMessageAction } from "@af/core/api-contract";
import { useState } from "react";
import { Composer, ComposerForm } from "@/components/composer-dock";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EllipsisIcon, PencilIcon, ListEndIcon, CornerDownRightIcon, XIcon } from "lucide-react";
import { actionStyle } from "@/components/composer-action";
import { Button } from "@/components/ui/button";

export type QueueEntry = {
  seq: number;
  text: string;
  /** It switches plan mode, which only the next turn can do. */
  waits?: boolean;
};

/** Edit in the same dock, keeping the normal draft separate until save or cancel. */
export function QueueEditor({
  message,
  files,
  plugins = false,
  messages,
  busy,
  onCancel,
  onAction,
  demo = false,
}: {
  message: QueueEntry;
  files?: FileScope;
  plugins?: boolean;
  messages: QueueEntry[];
  busy?: boolean;
  onCancel: () => void;
  onAction: (input: QueuedMessageAction) => void;
  demo?: boolean;
}) {
  const [value, setValue] = useState(message.text);
  const text = value.trim();
  const available = messages.some((m) => m.seq === message.seq);
  const remaining = messages.filter((m) => m.seq !== message.seq);
  const Box = demo ? ComposerForm : Composer;
  function save() {
    if (!busy && available && text) onAction({ action: "edit", seq: message.seq, text });
  }
  return (
    <Box
      slim
      name="Send a message"
      label="Message the agents"
      placeholder="Edit queued message…"
      value={value}
      files={files}
      plugins={plugins}
      focusKey={message.seq}
      onChange={setValue}
      readOnly={!!busy}
      onCancelEdit={onCancel}
      onSend={save}
      onQueue={save}
      setup={remaining.length > 0 && <MessageQueue messages={remaining} onAction={onAction} busy />}
      place={
        <span role="status" className="pl-1 text-muted-foreground">
          {available
            ? "Editing queued message"
            : "This message has left the queue. You can still copy your edits."}
        </span>
      }
      footer={
        <>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={busy || !available || !text}>
            Save
          </Button>
        </>
      }
    />
  );
}

export function MessageQueue({
  messages,
  onAction,
  onEdit,
  busy,
}: {
  messages: QueueEntry[];
  onEdit?: (message: QueueEntry) => void;
  onAction: (input: QueuedMessageAction) => void;
  busy?: boolean;
}) {
  return (
    <ol
      aria-label="Queued messages"
      aria-live="polite"
      className="max-h-32 overflow-y-auto bg-[color-mix(in_srgb,var(--card)_97%,black)] px-1.5 py-1 dark:bg-[color-mix(in_srgb,var(--muted)_88%,black)]"
    >
      {messages.map(({ seq, text, waits }) => (
        <li key={seq} className="flex min-w-0 items-center gap-2 pl-1.5">
          <ListEndIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm" title={text}>
            {text}
          </span>
          <div className="flex items-center text-muted-foreground">
            {!waits && (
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
            {onEdit && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className={actionStyle}
                    disabled={busy}
                    aria-label={`Message options: ${text}`}
                    title="Message options"
                  >
                    <EllipsisIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto">
                  <DropdownMenuItem onSelect={() => onEdit({ seq, text })}>
                    <PencilIcon /> Edit message
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

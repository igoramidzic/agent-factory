import { ArrowUpIcon, ListPlusIcon, LoaderIcon, PlayIcon, SquareIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

export function ServiceCommandWarning() {
  return (
    <p className="text-xs text-warning">
      Commands run inside the service and can access its files, credentials and network. Only use
      trusted code.
    </p>
  );
}

export const actionStyle =
  "hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10 focus-visible:bg-foreground/10";

export function QueueButton({
  onQueue,
  disabled,
  busy = false,
  primary = false,
}: {
  onQueue: () => void;
  disabled: boolean;
  busy?: boolean;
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
      {busy ? <LoaderIcon className="animate-spin" /> : <ListPlusIcon />}
      Queue{" "}
      <kbd aria-hidden="true" className="text-xs opacity-75">
        {primary ? "↵" : "⌘↵"}
      </kbd>
    </Button>
  );
}

/** Send and stop are one button to the browser, which would flash as its colors faded across. */
const AT_ONCE = "transition-none";

export type ComposerActionProps = ComponentProps<typeof ComposerAction>;

/** The box's button: send, queue, resume a cancelled task, or stop one that is working. */
export function ComposerAction({
  label = "Send",
  text,
  files = false,
  busy,
  disabled,
  resume,
  canSend,
  onQueue,
  onStop,
  stopping = false,
  dictating = false,
  transcribing = false,
}: {
  /** The send button's name, when it is not the task's own. */
  label?: string;
  text: string;
  /** Files are attached, which can go without words. */
  files?: boolean;
  /** A message is on its way. What can be stopped offers that at once, as if it had arrived. */
  busy: boolean;
  disabled: boolean;
  resume: boolean;
  canSend: boolean;
  /** Messages wait for the next turn instead of reaching this one. */
  onQueue?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
  /** It was asked to stop and has not yet. */
  stopping?: boolean;
  /** Words are coming, so this is already the button they will need. */
  dictating?: boolean;
  /** The message is sent once its last words are in. */
  transcribing?: boolean;
}) {
  if (
    onStop &&
    (busy || stopping || (!text && !disabled && !resume && !dictating && !transcribing))
  )
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={AT_ONCE}
        aria-label="Stop task"
        title="Stop task"
        disabled={stopping}
        onClick={(event) => {
          // The second click of a double click on Send lands here.
          if (event.detail < 2) onStop();
        }}
      >
        <SquareIcon className="size-3.5 fill-current" />
      </Button>
    );
  if (onQueue && (text || dictating))
    return (
      <QueueButton onQueue={onQueue} disabled={!canSend} busy={busy || transcribing} primary />
    );
  return (
    <Button
      type="submit"
      size={resume ? "default" : "icon"}
      className={AT_ONCE}
      aria-label={resume ? undefined : label}
      title={resume ? undefined : label}
      disabled={!canSend}
    >
      {busy || transcribing ? (
        <LoaderIcon className="animate-spin" />
      ) : resume ? (
        <PlayIcon data-icon="inline-start" />
      ) : (
        <ArrowUpIcon />
      )}
      {resume && (text || files || dictating ? "Send and resume" : "Resume task")}
    </Button>
  );
}

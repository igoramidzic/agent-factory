import { ArrowUpIcon, ListPlusIcon, LoaderIcon, PlayIcon, SquareIcon } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function ServiceCommandWarning() {
  return (
    <p className="text-xs text-warning">
      Commands run inside the service and can access its files, credentials and network. Only use
      trusted code.
    </p>
  );
}

export function ComposerForm({ children, onSend }: { children: ReactNode; onSend: () => void }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      className="border border-input bg-card text-card-foreground focus-within:border-ring/60 dark:bg-muted"
    >
      {children}
    </form>
  );
}

export function ChatComposer({
  inputRef,
  children,
  value,
  onChange,
  onSend,
  label,
  placeholder,
  busy,
  disabled = false,
  resume = false,
  onStop,
  maxLength = 20000,
}: {
  inputRef?: Ref<HTMLTextAreaElement>;
  children?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  label: string;
  placeholder: string;
  busy: boolean;
  disabled?: boolean;
  resume?: boolean;
  onStop?: (() => void) | undefined;
  maxLength?: number;
}) {
  const text = value.trim();
  const canSend = !busy && !disabled && (!!text || resume);
  return (
    <ComposerForm
      onSend={() => {
        if (canSend) onSend();
      }}
    >
      {children}
      <Textarea
        ref={inputRef}
        aria-label={label}
        rows={children ? 1 : 2}
        maxLength={maxLength}
        className={cn(
          "max-h-[30dvh] min-h-[4.5rem] resize-none [@media(max-height:480px)]:min-h-10 border-0 px-3 py-3 text-sm focus-visible:ring-0 disabled:bg-transparent md:text-sm dark:bg-transparent dark:disabled:bg-transparent",
          children && "min-h-10 max-h-[15dvh]",
        )}
        readOnly={busy}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat && text) event.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="flex justify-end px-2 pb-2">
        <ComposerAction
          text={text}
          busy={busy}
          disabled={disabled}
          resume={resume}
          canSend={canSend}
          onStop={onStop}
        />
      </div>
    </ComposerForm>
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
      {resume && (text || dictating ? "Send and resume" : "Resume task")}
    </Button>
  );
}

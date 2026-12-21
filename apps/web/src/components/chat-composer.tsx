import { ArrowUpIcon, LoaderIcon, PlayIcon, SquareIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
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

/** The box's button: send, resume a cancelled task, or stop one that is working. */
export function ComposerAction({
  label = "Send",
  text,
  busy,
  disabled,
  resume,
  canSend,
  onStop,
}: {
  /** The send button's name, when it is not the task's own. */
  label?: string;
  text: string;
  busy: boolean;
  disabled: boolean;
  resume: boolean;
  canSend: boolean;
  onStop?: (() => void) | undefined;
}) {
  if (onStop && !text && !busy && !disabled && !resume)
    return (
      <Button type="button" size="icon" aria-label="Stop task" title="Stop task" onClick={onStop}>
        <SquareIcon className="size-3.5 fill-current" />
      </Button>
    );
  return (
    <Button
      type="submit"
      size={resume ? "default" : "icon"}
      aria-label={resume ? undefined : label}
      title={resume ? undefined : label}
      disabled={!canSend}
    >
      {busy ? (
        <LoaderIcon className="animate-spin" />
      ) : resume ? (
        <PlayIcon data-icon="inline-start" />
      ) : (
        <ArrowUpIcon />
      )}
      {resume && (text ? "Send and resume" : "Resume task")}
    </Button>
  );
}

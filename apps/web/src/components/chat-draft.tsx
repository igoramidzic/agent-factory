import { CheckIcon, XIcon } from "lucide-react";
import { useContext, useLayoutEffect, type ReactNode } from "react";
import { RevealGrew } from "@/components/reveal";
import { Button } from "@/components/ui/button";

/**
 * A text the agent wrote to go somewhere else, as part of what it says in the chat. The bar
 * marks exactly what would be sent. What to do with it comes below, in `NextStep`.
 */
export function ChatDraft({
  icon,
  about,
  children,
}: {
  icon?: ReactNode;
  /** What it is and where it would go, on one line. */
  about: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 wrap-anywhere">
      <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        {icon}
        {about}
      </div>
      {children && (
        <div className="grid min-w-0 grid-cols-1 gap-2 border-l-2 border-input pl-4 text-[0.9375rem]/relaxed">
          {children}
        </div>
      )}
    </div>
  );
}

/** What the person can do next, as nothing but buttons. The first is the suggestion itself. */
export function NextStep({
  children,
  onDismiss,
  dismiss = "Not now",
  dismissLabel = "Dismiss",
  disabled = false,
}: {
  children: ReactNode;
  /** Without it there is no way past the choice. */
  onDismiss?: (() => void) | undefined;
  dismiss?: string;
  /** Tells the X from others on the page. */
  dismissLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border border-input bg-card p-3">
      {children}
      {onDismiss && (
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={onDismiss}
          >
            {dismiss}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            aria-label={dismissLabel}
            disabled={disabled}
            onClick={onDismiss}
          >
            <XIcon />
          </Button>
        </>
      )}
    </div>
  );
}

/** What became of a draft, where its buttons were. The draft above it stays as it was. */
export function DraftStatus({
  done = false,
  link,
  children,
}: {
  /** It was sent or saved. */
  done?: boolean;
  /** Where it is now. */
  link?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground">
      <p role="status" className="flex min-w-0 items-center gap-2">
        {done && <CheckIcon aria-hidden="true" className="size-4 shrink-0" />}
        {children}
      </p>
      {link && (
        <Button asChild variant="outline" size="sm">
          {link}
        </Button>
      )}
    </div>
  );
}

/** The answer to what someone chose from the buttons under a draft. */
export function DraftOutcome({
  busy = false,
  link,
  children,
}: {
  busy?: boolean;
  link?: ReactNode;
  children: string;
}) {
  // It is read after the message it is under, and stays in view with it.
  const grew = useContext(RevealGrew);
  useLayoutEffect(() => grew?.(), [grew, children]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-2 text-[0.9375rem]/relaxed wrap-anywhere">
      <p role="status" className={busy ? "shimmer" : undefined}>
        {children}
      </p>
      {link && (
        <Button asChild variant="outline" size="sm">
          {link}
        </Button>
      )}
    </div>
  );
}

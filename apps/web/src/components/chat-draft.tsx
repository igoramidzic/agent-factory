import { CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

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

/** What became of a draft, in one line that opens to show all of it. */
export function DecidedDraft({
  name,
  status,
  gist,
  done,
  link,
  children,
}: {
  name: string;
  status: string;
  /** One line of it, to tell it apart. */
  gist?: string | undefined;
  /** It was sent or saved. */
  done: boolean;
  /** Where it is now. */
  link?: ReactNode;
  children: ReactNode;
}) {
  const Icon = done ? CheckIcon : XIcon;
  return (
    <Collapsible>
      <div className="flex min-w-0 items-center gap-3">
        <CollapsibleTrigger className="min-w-0 items-center gap-2 py-1 text-muted-foreground hover:text-foreground">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <span className="shrink-0 max-sm:shrink max-sm:truncate">
            {name} · <span>{status}</span>
          </span>
          {gist && <span className="min-w-0 truncate opacity-70 max-sm:hidden">“{gist}”</span>}
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
          />
        </CollapsibleTrigger>
        {link && (
          <Button asChild variant="outline" size="sm" className="ml-auto">
            {link}
          </Button>
        )}
      </div>
      <CollapsibleContent>
        <div className="mt-2 grid grid-cols-1 gap-2 border-l-2 border-input pl-4">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

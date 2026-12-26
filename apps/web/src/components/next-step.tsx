import type { ProposalOffer } from "@af/core/api-contract";
import { LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";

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
    <div className="flex min-w-0 flex-wrap items-center gap-2 border border-input p-3">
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

/** ⌘↵ or Ctrl+↵ chooses the suggestion, unless something is being typed. */
export function useSuggestionShortcut(button: RefObject<HTMLButtonElement | null>, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        // It has not come in yet.
        button.current?.closest("[hidden]")
      )
        return;
      const target = event.target;
      if (
        target !== document.body &&
        target !== button.current &&
        !(
          target instanceof HTMLTextAreaElement &&
          !target.value &&
          target.closest('[data-slot="task-composer"]')
        )
      )
        return;
      event.preventDefault();
      button.current?.click();
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [button, on]);
}

export const suggestionKeys = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵");

/**
 * What the agent proposed at the end of its answer. The button says the message in the chat, as
 * if the person typed it, and the agent does the rest in its next turn.
 */
export function ProposalSuggestion({
  offer: { label, message },
  busy,
  sending,
  shortcut,
  onSend,
  onDismiss,
}: {
  offer: ProposalOffer;
  busy: boolean;
  /** The message is on its way. */
  sending: boolean;
  /** Another suggestion on the page can have the keys. */
  shortcut: boolean;
  onSend: (text: string) => void;
  onDismiss: () => void;
}) {
  const primary = useRef<HTMLButtonElement>(null);
  const keys = shortcut && !busy;
  useSuggestionShortcut(primary, keys);
  return (
    <div role="group" aria-label={message} className="mt-3 min-w-0 animate-reveal text-sm">
      <NextStep onDismiss={onDismiss} dismissLabel="Dismiss suggestion">
        <Button
          ref={primary}
          type="button"
          size="sm"
          disabled={busy}
          aria-keyshortcuts={keys ? "Meta+Enter Control+Enter" : undefined}
          title={`Says “${message}”` + (keys ? ` (${suggestionKeys()})` : "")}
          onClick={() => onSend(message)}
        >
          {sending && <LoaderIcon className="animate-spin" />}
          {label}
        </Button>
      </NextStep>
    </div>
  );
}

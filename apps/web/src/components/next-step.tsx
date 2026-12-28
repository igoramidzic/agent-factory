import type { ProposalOffer } from "@af/core/api-contract";
import { LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { isMac } from "@/lib/utils";

/** What the person can do next, as nothing but buttons. The first is the suggestion itself. */
export function NextStep({
  children,
  onDecline,
  decline = "Not now",
  declineTitle,
  declining = false,
  onDismiss,
  dismissLabel = "Dismiss",
  busy = false,
  disabled = false,
}: {
  children: ReactNode;
  /** Says no to the suggestion. */
  onDecline?: (() => void) | undefined;
  decline?: string;
  declineTitle?: string;
  /** The no is on its way. */
  declining?: boolean;
  /** Only puts the buttons away. Without it there is no way past the choice. */
  onDismiss?: (() => void) | undefined;
  /** Tells the X from others on the page. */
  dismissLabel?: string;
  /** Nothing can be said now. The buttons can still be put away. */
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border border-input p-3">
      {children}
      {onDecline && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || disabled}
          title={declineTitle}
          onClick={onDecline}
        >
          {declining && <LoaderIcon className="animate-spin" />}
          {decline}
        </Button>
      )}
      {onDismiss && (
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
      )}
    </div>
  );
}

/**
 * ⌘↵ or Ctrl+↵ chooses the suggestion, unless something is being typed. `card` is what holds it
 * with its other buttons, where one of those can have the focus.
 */
export function useSuggestionShortcut(
  button: RefObject<HTMLButtonElement | null>,
  on: boolean,
  card?: RefObject<HTMLElement | null>,
) {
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
        !(target instanceof Node && card?.current?.contains(target)) &&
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
  }, [button, on, card]);
}

export const suggestionKeys = () => (isMac() ? "⌘↵" : "Ctrl ↵");

/** The no to a proposal. It names what is not to be done, as more than one thing can be open. */
const declined = (message: string) =>
  `Don’t ${message.charAt(0).toLowerCase()}${message.slice(1).replace(/\.$/, "")} yet.`;

/**
 * What the agent proposed at the end of its answer. Either button says its message in the chat,
 * as if the person typed it, and the agent does the rest in its next turn.
 */
export function ProposalSuggestion({
  offer: { label, message },
  busy,
  sending,
  shortcut,
  onSend,
  onDecline,
  onDismiss,
}: {
  offer: ProposalOffer;
  busy: boolean;
  /** The message on its way. */
  sending: string | undefined;
  /** Another suggestion on the page can have the keys. */
  shortcut: boolean;
  onSend: (text: string) => void;
  onDecline: (text: string) => void;
  onDismiss: () => void;
}) {
  const primary = useRef<HTMLButtonElement>(null);
  const keys = shortcut && !busy;
  const no = declined(message);
  useSuggestionShortcut(primary, keys);
  return (
    <div role="group" aria-label={message} className="mt-3 min-w-0 animate-reveal text-sm">
      <NextStep
        onDecline={() => onDecline(no)}
        declineTitle={`Says “${no}”`}
        declining={sending === no}
        onDismiss={onDismiss}
        dismissLabel="Dismiss suggestion"
        busy={busy}
      >
        <Button
          ref={primary}
          type="button"
          size="sm"
          disabled={busy}
          aria-keyshortcuts={keys ? "Meta+Enter Control+Enter" : undefined}
          title={`Says “${message}”` + (keys ? ` (${suggestionKeys()})` : "")}
          onClick={() => onSend(message)}
        >
          {sending === message && <LoaderIcon className="animate-spin" />}
          {label}
        </Button>
      </NextStep>
    </div>
  );
}

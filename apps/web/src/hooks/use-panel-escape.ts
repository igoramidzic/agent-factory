import { useEffect, useEffectEvent, type RefObject } from "react";

/**
 * Escape steps back from a panel beside the chat: from its full size first, then out of it.
 * Not when a menu or dialog took the key, or someone is writing a message.
 */
export function usePanelEscape(panel: RefObject<HTMLElement | null>, back?: () => void) {
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const typing =
      event.target instanceof HTMLElement &&
      !!event.target.closest("textarea,[role=textbox]") &&
      !panel.current?.contains(event.target);
    if (event.key !== "Escape" || event.defaultPrevented || typing || !back) return;
    event.preventDefault();
    back();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);
}

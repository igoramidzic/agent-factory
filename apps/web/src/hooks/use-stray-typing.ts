import { useEffect, useEffectEvent, type RefObject } from "react";
import { focusAt, type ComposerField } from "@/components/composer-input";
import { isCovered } from "@/lib/utils";

/** Takes letters for itself: to write them down, or to jump to what starts with them. */
const TAKES_TYPING =
  "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=listbox],[role=menu]";
const PANEL = '[aria-label="Side panel"]';

/** The chat box someone means: the side panel's when they are in the panel, or else the page's. */
function nearestBox() {
  const all = [...document.querySelectorAll("form[data-chat-box]")];
  const boxes = all.filter((box) => !box.closest("[inert]"));
  // A press on plain text focuses nothing, but leaves the caret there.
  const at =
    document.activeElement === document.body
      ? (window.getSelection()?.anchorNode ?? null)
      : document.activeElement;
  const near = boxes.find((box) => box.closest(PANEL)?.contains(at));
  // A page without a box, as while a plan waits, leaves the panel's alone.
  return near ?? (all.some((box) => !box.closest(PANEL)) ? boxes[0] : undefined);
}

/** Typing while nothing else takes it goes to the end of the chat box, first character included. */
export function useStrayTyping(
  form: RefObject<HTMLFormElement | null>,
  input: RefObject<ComposerField | null>,
  on: boolean,
) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      !on ||
      !input.current ||
      event.defaultPrevented ||
      event.isComposing ||
      // Named keys, such as Enter, are longer. Space scrolls the page or presses a button.
      event.key.length !== 1 ||
      event.key === " " ||
      // AltGr types characters such as @, and Windows reports it as Ctrl+Alt.
      ((event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState("AltGraph")) ||
      (event.target instanceof Element && event.target.closest(TAKES_TYPING)) ||
      isCovered() ||
      nearestBox() !== form.current
    )
      return;
    // The browser types the key once this is done, into whatever has the focus by then.
    focusAt(input.current);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);
}

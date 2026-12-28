import type { ChatMatch } from "@af/core/api-contract";
import { useLayoutEffect } from "react";
import { useLocation } from "react-router";

/** A message to open a chat at, and the words in it that were searched for. */
export interface FoundMessage extends Pick<ChatMatch, "seq" | "text"> {
  chatId: string;
}

/**
 * Goes with a link to a chat, beside its address and never in it. Whatever the chat does to its
 * own address afterwards drops it, so nothing pulls the reader back to the message.
 */
export const foundState = (found: FoundMessage) => ({ found });

/** The highlight that `::highlight()` colours in `index.css`. */
const NAME = "found";

/** Every place where the text stands in what is on screen of the message. */
function places(message: HTMLElement, text: string): Range[] {
  const nodes: { node: Node; from: number }[] = [];
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  let shown = "";
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.parentElement?.closest(".sr-only")) continue;
    nodes.push({ node, from: shown.length });
    shown += (node.textContent ?? "").replace(/\s/g, " ");
  }
  const at = (offset: number) => {
    const { node, from } = nodes.findLast((entry) => entry.from <= offset)!;
    return [node, Math.min(offset - from, node.textContent?.length ?? 0)] as const;
  };
  const words = text.toLowerCase();
  const all = shown.toLowerCase();
  const found: Range[] = [];
  for (let from = all.indexOf(words); words && from !== -1;) {
    const range = document.createRange();
    range.setStart(...at(from));
    // Its last letter, and past it: the next one can be in another element.
    const [node, last] = at(from + words.length - 1);
    range.setEnd(node, Math.min(last + 1, node.textContent?.length ?? 0));
    found.push(range);
    from = all.indexOf(words, from + words.length);
  }
  return found;
}

/**
 * Shows the message a search found, each time the reader goes to it, with the words marked. Their
 * marks stay until the reader goes somewhere else.
 */
export function useFoundMessage(
  chatId: string,
  /** The conversation is drawn. */
  ready: boolean,
  { scroller, showAt }: { scroller: HTMLElement | null; showAt: (top: number) => void },
) {
  const location = useLocation();
  const { key } = location;
  const found = (location.state as { found?: FoundMessage } | null)?.found;
  const seq = found?.chatId === chatId ? found.seq : undefined;
  const text = found?.text ?? "";
  useLayoutEffect(() => {
    if (!ready || !scroller || seq === undefined) return;
    const messages = [...scroller.querySelectorAll<HTMLElement>("[data-message]")];
    // One that is folded away is not there. The message before it is close by.
    const message = messages.findLast((element) => Number(element.dataset.message) <= seq);
    if (!message) return;
    const exact = Number(message.dataset.message) === seq;
    const words = exact ? places(message, text) : [];
    const box = message.getBoundingClientRect();
    const line = words[0]?.getBoundingClientRect();
    // A long first message shows only its start, so the words can be out of sight.
    const { top } = line && line.bottom <= box.bottom ? line : box;
    // Above the middle, where the eye starts to read.
    showAt(
      scroller.scrollTop + top - scroller.getBoundingClientRect().top - scroller.clientHeight / 4,
    );
    // Browsers without it still open the chat at the message.
    if (!words.length || typeof Highlight === "undefined") return;
    CSS.highlights.set(NAME, new Highlight(...words));
    return () => {
      CSS.highlights.delete(NAME);
    };
  }, [ready, scroller, showAt, seq, text, key]);
}

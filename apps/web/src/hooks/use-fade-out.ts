import { useCallback, useLayoutEffect, useRef, useState } from "react";

const FADE_OUT_MS = 150;

/** A chat as it looks now, to fade out once it is gone. One that never opened leaves nothing. */
function picture(root: HTMLElement): HTMLElement | null {
  const chat = root.querySelector<HTMLElement>('[data-slot="task-page"]');
  if (!chat?.animate || chat.ariaBusy === "true") return null;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  const from = root.getBoundingClientRect();
  const at = chat.getBoundingClientRect();
  const copy = chat.cloneNode(true) as HTMLElement;
  copy.removeAttribute("data-slot");
  // The chat box is not in it: that is carried over to the next chat. Nor are details that a
  // panel covered. What had already faded in must not do so again.
  copy.classList.add(
    "**:animate-none!",
    "[&_[data-slot=task-composer]]:invisible",
    "[&_aside[inert]]:invisible",
  );
  Object.assign(copy.style, {
    position: "absolute",
    left: `${at.left - from.left}px`,
    top: `${at.top - from.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
  });
  return copy;
}

/** Where everything that scrolls in a chat is. A copy starts at the top. */
const scrolled = (root: Element) =>
  [...root.querySelectorAll('[data-slot="task-history"], aside')].map((part) => part.scrollTop);

/**
 * Fades out the chat being left when another takes its place. The next one is on the page and
 * loading meanwhile, and waits for `leaving` to end before it shows. `root` goes on what holds
 * the chat, `layer` on an empty element over it, and the chat calls `onLeave` as it unmounts.
 */
export function useFadeOut(id: string) {
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const left = useRef<{ copy: HTMLElement; scroll: number[] } | null>(null);
  const [leaving, setLeaving] = useState(false);

  const onLeave = useCallback(() => {
    const copy = root.current && picture(root.current);
    left.current = copy && { copy, scroll: scrolled(root.current!) };
  }, []);

  useLayoutEffect(() => {
    const last = left.current;
    left.current = null;
    if (!last || !layer.current) return;
    const { copy, scroll } = last;
    layer.current.append(copy);
    copy.querySelectorAll('[data-slot="task-history"], aside').forEach((part, index) => {
      part.scrollTop = scroll[index] ?? 0;
    });
    setLeaving(true);
    const done = () => {
      copy.remove();
      setLeaving(false);
    };
    copy
      .animate({ opacity: 0 }, { duration: FADE_OUT_MS, easing: "ease-out", fill: "forwards" })
      .finished.then(done, done);
  }, [id]);

  return { root, layer, leaving, onLeave };
}

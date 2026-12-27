/** How long a scrollbar stays after the last scroll, in milliseconds. */
export const SCROLLBAR_LINGER_MS = 900;

/**
 * Scrollbars show only while their element scrolls, as on macOS: each element that scrolls
 * is marked `data-scrolling` until it has been still for a moment. The styles in index.css
 * hide every scrollbar's thumb without that mark. Returns a function that stops watching.
 */
export function showScrollbarsWhileScrolling(root: Document = document): () => void {
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const onScroll = (event: Event) => {
    const target = event.target === root ? root.documentElement : event.target;
    if (!(target instanceof Element)) return;
    if (!target.hasAttribute("data-scrolling")) target.setAttribute("data-scrolling", "");
    clearTimeout(timers.get(target));
    timers.set(
      target,
      setTimeout(() => {
        timers.delete(target);
        target.removeAttribute("data-scrolling");
      }, SCROLLBAR_LINGER_MS),
    );
  };
  // Scrolling does not bubble, but every element's scroll passes the document on capture.
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    root.removeEventListener("scroll", onScroll, { capture: true });
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };
}

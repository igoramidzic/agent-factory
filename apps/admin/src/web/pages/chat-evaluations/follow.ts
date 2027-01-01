import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { rangeOf } from "@/lib/chat-evaluations/quotes";
import { placeOf, type Shown } from "./trial-parts";

/** What scrolls the page. */
const pageOf = (element: Element | null) => element?.closest("main") ?? null;
const NEAR = 48;
const isCalm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Keeps the end of something that grows in view. It lets go as soon as somebody scrolls away, and
 * takes hold again when they return to the end.
 */
export function useFollow(
  end: RefObject<HTMLElement | null>,
  {
    grows,
    news,
    starts,
  }: {
    grows: boolean;
    news: unknown;
    /** It begins at the end, and not where the page does. */
    starts: boolean;
  },
): { follows: boolean; follow: () => void } {
  const [follows, setFollows] = useState(starts);
  const held = useRef(starts);
  const begun = useRef(false);
  const hold = useCallback((next: boolean) => {
    held.current = next;
    setFollows(next);
  }, []);
  const toEnd = useCallback(
    (behavior: ScrollBehavior) => {
      const page = pageOf(end.current);
      if (!page || !end.current) return;
      const below =
        end.current.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom;
      // Whatever becomes shorter would pull the page up, as if somebody had scrolled away.
      if (below + 24 > 0) page.scrollBy({ top: below + 24, behavior });
    },
    [end],
  );
  useEffect(() => {
    const page = pageOf(end.current);
    if (!grows || !page) return;
    let last = page.scrollTop;
    const scrolled = () => {
      const { scrollTop } = page;
      const below =
        end.current!.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom;
      if (scrollTop < last - 2) hold(false);
      else if (scrollTop > last && Math.abs(below) < NEAR) hold(true);
      last = scrollTop;
    };
    page.addEventListener("scroll", scrolled, { passive: true });
    return () => page.removeEventListener("scroll", scrolled);
  }, [end, grows, hold]);
  useLayoutEffect(() => {
    if (begun.current) {
      if (held.current) toEnd(isCalm() ? "instant" : "smooth");
      return;
    }
    // A page that opens goes to its top first.
    const frame = requestAnimationFrame(() => {
      begun.current = true;
      if (held.current) toEnd("instant");
    });
    return () => cancelAnimationFrame(frame);
  }, [news, toEnd]);
  return {
    follows: follows && grows,
    follow: () => {
      hold(true);
      toEnd("instant");
    },
  };
}

const MARK = "quote";

/** Leads to a place on the page, and marks the words that it is about. */
export function useShown(): { shown: Shown | null; show: (shown: Shown) => void } {
  const [shown, show] = useState<Shown | null>(null);
  useEffect(() => {
    if (!shown) return;
    // What was closed until now has its height a moment later.
    const timer = setTimeout(() => {
      const place = document.getElementById(placeOf(shown.id));
      if (!place) return;
      const range = shown.quote ? rangeOf(place, shown.quote) : null;
      const at = range?.startContainer.parentElement ?? place;
      at.scrollIntoView({
        block: range ? "center" : "nearest",
        behavior: isCalm() ? "auto" : "smooth",
      });
      // Older browsers only scroll there.
      if (range && "highlights" in CSS) CSS.highlights.set(MARK, new Highlight(range));
    }, 220);
    return () => {
      clearTimeout(timer);
      if (typeof CSS !== "undefined" && "highlights" in CSS) CSS.highlights.delete(MARK);
    };
  }, [shown]);
  return { shown, show };
}

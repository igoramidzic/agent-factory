import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** How near the end still counts as reading the newest, in pixels. */
const NEAR_END = 48;
// Retain scroll offsets only while this tab is open. Never cache transcript content.
const readingPositions = new Map<string, number>();

/**
 * Keeps the newest of `count` entries in view until the reader scrolls away from it. A
 * chat opens on its newest entry. `history` goes on the element that scrolls.
 */
export function useFollowLatest(count: number, live: boolean, session?: string) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const pinned = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const jumpToLatest = useCallback(() => {
    pinned.current = true;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [scroller]);

  /** Scrolls to this offset, which leaves the newest entry unless it is still in view there. */
  const showAt = useCallback(
    (top: number) => {
      if (!scroller) return;
      scroller.scrollTop = top;
      pinned.current =
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - NEAR_END;
      setShowLatest(!pinned.current);
    },
    [scroller],
  );

  const followIfPinned = useCallback(() => {
    if (pinned.current) jumpToLatest();
  }, [jumpToLatest]);

  // Follow the newest event while the reader is at the end; leave them alone otherwise.
  useEffect(() => {
    if (!scroller) return;
    const onScroll = () => {
      pinned.current =
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - NEAR_END;
      setShowLatest(!pinned.current);
    };
    // The viewport shrinks when the queue or a longer message grows the box. Preserve
    // the reader's position before measuring the new distance from the end.
    let height = scroller.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = scroller.clientHeight;
      if (pinned.current && nextHeight < height) scroller.scrollTop = scroller.scrollHeight;
      height = nextHeight;
      onScroll();
    });
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [scroller]);
  const wasLive = useRef(false);
  const landed = useRef(false);
  useLayoutEffect(
    () => () => {
      if (!session || !landed.current || !scroller) return;
      readingPositions.delete(session);
      if (!pinned.current) {
        readingPositions.set(session, scroller.scrollTop);
        if (readingPositions.size > 40)
          readingPositions.delete(readingPositions.keys().next().value!);
      }
    },
    [session, scroller],
  );
  useLayoutEffect(() => {
    const arriving = !landed.current && scroller !== null && count > 0;
    if (arriving) {
      landed.current = true;
      const position = session && readingPositions.get(session);
      if (
        typeof position === "number" &&
        position + scroller.clientHeight < scroller.scrollHeight - NEAR_END
      ) {
        scroller.scrollTop = position;
        pinned.current = false;
        setShowLatest(true);
      }
    }
    if (arriving || live || wasLive.current) followIfPinned();
    wasLive.current = live;
  }, [count, live, scroller, followIfPinned, session]);

  return { history: setScroller, scroller, showLatest, jumpToLatest, showAt, followIfPinned };
}

/**
 * Keeps the end of a chat in view, if it was, while the page around it changes: files are listed
 * after the last answer, and an open panel makes the conversation narrower and so longer.
 */
export function useKeepEnd(
  { showLatest, jumpToLatest }: ReturnType<typeof useFollowLatest>,
  { live, listsFiles, beside }: { live: boolean; listsFiles: boolean; beside: boolean },
) {
  const atLatest = useRef(true);
  useEffect(() => {
    atLatest.current = !showLatest;
  });
  const wasLive = useRef(false);
  useLayoutEffect(() => {
    if (live) wasLive.current = true;
    else if (listsFiles && wasLive.current) {
      wasLive.current = false;
      if (atLatest.current) jumpToLatest();
    }
  }, [live, listsFiles, jumpToLatest]);
  const wasBeside = useRef(beside);
  useEffect(() => {
    if (wasBeside.current === beside) return;
    wasBeside.current = beside;
    if (!atLatest.current) return;
    const until = performance.now() + 300;
    let frame = requestAnimationFrame(function follow() {
      jumpToLatest();
      if (performance.now() < until) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [beside, jumpToLatest]);
}

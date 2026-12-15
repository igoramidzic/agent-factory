import { useEffect, useRef } from "react";

/**
 * The end of a long list: the next page is asked for as it comes near the screen, so
 * the list just goes on. No button, and nothing standing in for rows still on their way.
 */
export function LoadMore({
  more,
  loading,
  onLoad,
}: {
  more: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = end.current;
    if (!element || !more || loading) return;
    // Observing fires once at the start too: a page too short to scroll fills itself up.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoad();
      },
      { rootMargin: "0px 0px 800px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [more, loading, onLoad]);
  return more ? <div ref={end} aria-hidden="true" className="h-px" /> : null;
}

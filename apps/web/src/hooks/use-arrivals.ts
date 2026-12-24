import { useCallback, useEffect, useRef, type AnimationEvent, type CSSProperties } from "react";

/** How long after the one before it each new entry starts to show. */
const STEP_MS = 140;

/** A new line of a list, opening from nothing. For an element with one child. */
export const ARRIVING = "grid motion-safe:animate-arrive *:min-h-0 *:overflow-hidden";

interface Arrival {
  arriving: boolean;
  /** For the element that carries the animation. */
  props: { style?: CSSProperties; onAnimationEnd?: (event: AnimationEvent) => void };
}
const SETTLED: Arrival = { arriving: false, props: {} };

/**
 * Which entries of a list have just arrived, so they can flow in one after another even when
 * they were added at the same moment. What the list held when it was first `ready` was there
 * already and does not move.
 */
export function useArrivals(ids: readonly string[], ready = true): (id: string) => Arrival {
  const list = useRef({
    open: false,
    /** When the next arrival may start. */
    next: 0,
    /** The delay of each entry still arriving. Null: it is in its place. */
    delays: new Map<string, number | null>(),
  });
  const { delays } = list.current;
  for (const id of ids) {
    if (delays.has(id)) continue;
    if (!list.current.open) {
      delays.set(id, null);
      continue;
    }
    const now = performance.now();
    const start = Math.max(now, list.current.next);
    list.current.next = start + STEP_MS;
    delays.set(id, Math.round(start - now));
  }
  useEffect(() => {
    if (ready) list.current.open = true;
  }, [ready]);
  return useCallback((id) => {
    const { delays } = list.current;
    const delay = delays.get(id) ?? null;
    if (delay === null) return SETTLED;
    return {
      arriving: true,
      props: {
        style: { animationDelay: delay + "ms" },
        // Shown again later, say in a dialog, it is no longer new.
        onAnimationEnd: (event) => {
          if (event.target === event.currentTarget) delays.set(id, null);
        },
      },
    };
  }, []);
}

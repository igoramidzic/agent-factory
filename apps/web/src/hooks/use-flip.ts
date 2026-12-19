import { useLayoutEffect, useRef, type RefObject } from "react";

const MOVE = { duration: 320, easing: "cubic-bezier(0.2, 0, 0, 1)" };

interface Place {
  top: number;
  group: string | undefined;
}

/**
 * Rows that change place travel there instead of jumping: a task that starts needing an
 * answer rises to its section, and the rows it leaves close up behind it. Rows are the
 * elements with `data-flip` (their id) under `root`; `data-flip-group` says which section
 * one is in, and `data-flip-flash` has it light up on arriving in a new one.
 * Nothing moves on the first render, in a hidden tab, for someone who asked for less
 * motion, or when too much changed at once to follow, such as a search.
 */
export function useFlip(root: RefObject<HTMLElement | null>, enabled = true) {
  const before = useRef<Map<string, Place>>(undefined);
  useLayoutEffect(() => {
    const container = root.current;
    if (!container) return;
    const rows = [...container.querySelectorAll<HTMLElement>("[data-flip]")];
    const places = new Map<string, Place>();
    // Measured from the list itself, so that scrolling the page moves nothing.
    const origin = container.getBoundingClientRect().top;
    for (const row of rows)
      places.set(row.dataset.flip!, {
        top: row.getBoundingClientRect().top - origin,
        group: row.dataset.flipGroup,
      });
    const previous = before.current;
    before.current = places;
    if (!previous || !enabled || document.hidden || !rows[0]?.animate) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const known = rows.filter((row) => previous.has(row.dataset.flip!));
    const regrouped = known.filter(
      (row) => previous.get(row.dataset.flip!)!.group !== row.dataset.flipGroup,
    );
    // Only a task changing section is worth following with the eye.
    if (!regrouped.length || regrouped.length > 3) return;
    for (const row of known) {
      const from = previous.get(row.dataset.flip!)!.top;
      const by = from - places.get(row.dataset.flip!)!.top;
      if (Math.abs(by) < 1) continue;
      row.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], MOVE);
    }
    for (const row of regrouped) {
      if (row.dataset.flipFlash === undefined) continue;
      row.animate(
        [{ backgroundColor: "color-mix(in oklab, var(--primary) 30%, transparent)" }, {}],
        { duration: 1200, easing: "ease-out" },
      );
    }
  });
}

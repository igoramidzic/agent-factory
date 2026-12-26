import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { nextReveal, REVEAL } from "@/lib/reveal";
import { reducedMotion } from "@/lib/utils";

/**
 * Where in the Markdown below new words start, so they fade in. Unset, Markdown shows its
 * text as it is.
 */
export const RevealFrom = createContext<number | undefined>(undefined);

/** Called as revealed text grows, so a reader at the end of the chat stays there. */
export const RevealGrew = createContext<(() => void) | undefined>(undefined);

/** Told of each thing that starts (1) or stops (-1) holding back what belongs under the newest reply. */
export const HoldEnd = createContext<((change: 1 | -1) => void) | undefined>(undefined);

/** The newest reply is still being typed out, so what belongs under it waits. */
export const EndHeld = createContext(false);

/** Holds back what belongs under the newest reply, before it could be painted. */
export function useHoldEnd(on: boolean) {
  const hold = useContext(HoldEnd);
  useLayoutEffect(() => {
    if (!on || !hold) return;
    hold(1);
    return () => hold(-1);
  }, [on, hold]);
}

interface View {
  shown: number;
  /** Words before this have finished fading in. */
  settled: number;
}

/**
 * Shows `text` a little at a time as it grows, instead of a whole chunk at once. With
 * `fromStart`, the text there on mount is revealed too; otherwise only what arrives later.
 */
export function useReveal(text: string, fromStart: boolean) {
  const [view, setView] = useState<View>(() =>
    fromStart && !reducedMotion()
      ? { shown: 0, settled: 0 }
      : { shown: text.length, settled: text.length },
  );
  const current = useRef(view);
  current.current = view;
  // When each length was shown. A word is settled once its fade has had time to end. Kept
  // across chunks: they can arrive faster than a fade.
  const marks = useRef<{ at: number; shown: number }[]>([]);
  const done = view.shown >= text.length && view.settled >= text.length;

  useEffect(() => {
    if (done) return;
    if (reducedMotion()) {
      setView({ shown: text.length, settled: text.length });
      return;
    }
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      let { shown, settled } = current.current;
      shown = Math.min(nextReveal(shown, text, now - last), text.length);
      settled = Math.min(settled, shown);
      last = now;
      const times = marks.current;
      times.push({ at: now, shown });
      while (times[0] && times[0].at <= now - REVEAL.fadeMs) settled = times.shift()!.shown;
      settled = Math.min(settled, shown);
      if (shown !== current.current.shown || settled !== current.current.settled) {
        current.current = { shown, settled };
        setView(current.current);
      }
      if (shown < text.length || settled < text.length) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [text, done]);

  useHoldEnd(!done);
  const grew = useContext(RevealGrew);
  useLayoutEffect(() => {
    if (view.shown) grew?.();
  }, [view.shown, grew]);

  const shown = Math.min(view.shown, text.length);
  return {
    text: text.slice(0, shown),
    /** Where words still fading in start, while any are. */
    fadeFrom: done ? undefined : Math.min(view.settled, shown),
  };
}

/** Reveals `text` for `children` to render, fading in each word as it appears. */
export function Reveal({
  text,
  fromStart,
  after,
  children,
}: {
  text: string;
  fromStart: boolean;
  /** Comes in once all of it is shown. */
  after?: ReactNode;
  children: (text: string) => ReactNode;
}) {
  const reveal = useReveal(text, fromStart);
  return (
    <>
      <RevealFrom value={reveal.fadeFrom}>{children(reveal.text)}</RevealFrom>
      {reveal.fadeFrom === undefined && after}
    </>
  );
}

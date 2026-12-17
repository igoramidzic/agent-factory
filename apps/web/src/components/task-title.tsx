import { useLayoutEffect, useRef, useState } from "react";
import { cn, reducedMotion } from "@/lib/utils";

/** Time-based so a long prompt or a slow frame never leaves the title half typed. */
export function titleTransition(from: string, to: string) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const split = (text: string) => Array.from(segmenter.segment(text), (part) => part.segment);
  const before = split(from);
  const after = split(to);
  const erase = Math.min(360, before.length * 12);
  const start = erase + 90;
  const type = Math.min(760, after.length * 25);
  return (elapsed: number) => {
    if (elapsed < erase)
      return before.slice(0, Math.ceil(before.length * (1 - elapsed / erase))).join("");
    if (elapsed < start) return "";
    if (elapsed >= start + type) return null;
    return after.slice(0, Math.floor((after.length * (elapsed - start)) / type)).join("");
  };
}

/** Mount with the actual title. Only a live rename of this task is animated. */
export function TaskTitle({ title, className }: { title: string; className: string }) {
  const current = useRef(title);
  const [visible, setVisible] = useState(title);
  useLayoutEffect(() => {
    if (current.current === title) return;
    const show = (text: string) => {
      current.current = text;
      setVisible(text);
    };
    if (document.hidden || reducedMotion()) {
      show(title);
      return;
    }
    const textAt = titleTransition(current.current, title);
    const start = performance.now();
    let frame: number;
    const tick = (now: number) => {
      const text = textAt(Math.max(0, now - start));
      show(text ?? title);
      if (text !== null) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [title]);

  // Keep the accessible name and the space for the finished title throughout.
  const animating = visible !== title;
  return (
    <span className="grid min-w-0 grid-cols-1">
      <span className={cn("col-start-1 row-start-1", className, animating && "opacity-0")}>
        {title}
      </span>
      {animating && (
        <span
          aria-hidden="true"
          className={cn(
            "col-start-1 row-start-1 after:ml-px after:inline-block after:h-[0.95em] after:w-[2px] after:translate-y-[0.1em] after:rounded-full after:bg-primary",
            className,
          )}
        >
          {visible}
        </span>
      )}
    </span>
  );
}

import { useMemo } from "react";
import { boxGlyph } from "@/lib/box-art";
import { cn } from "@/lib/utils";

/** How long the boxes take to all appear, from the middle one to the corners starting. */
const SPREAD_MS = 240;

/**
 * A small mark of boxes drawn from `seed`, filling in from the middle. Every new chat gets its
 * own, numbered, so the empty page has something to look at.
 */
export function BoxArt({ seed, className }: { seed: number; className?: string }) {
  const cells = useMemo(() => boxGlyph(seed), [seed]);
  return (
    <figure
      aria-hidden="true"
      className={cn("grid justify-items-center gap-3 select-none", className)}
    >
      <div key={seed} className="grid grid-cols-5 gap-[3px]">
        {cells.map(({ x, y, filled, order }) => (
          <span
            key={`${x}.${y}`}
            className={cn(
              "size-3.5 motion-safe:animate-box-grow",
              // Muted: a mid shade, and the empty boxes faint.
              filled ? "bg-foreground/45" : "border border-foreground/[0.12]",
            )}
            style={{ animationDelay: `${Math.round(order * SPREAD_MS)}ms` }}
          />
        ))}
      </div>
      <figcaption className="font-mono text-[0.625rem] tracking-wider text-muted-foreground uppercase">
        No. {String(seed).padStart(4, "0")}
      </figcaption>
    </figure>
  );
}

import { useEffect, useState } from "react";
import { cn } from "cn";
import { Slider as SliderPrimitive } from "radix-ui";

/** Half the thumb's width in pixels: its centre travels between these insets. */
const HALF_THUMB = 18;

const KEY_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1,
};

/**
 * A thick slider over the whole steps 0 to `max`, with a dot at each. The thumb
 * follows the pointer freely while dragging and snaps to the nearest step on
 * release. The value changes as soon as the nearest step does.
 */
function Slider({
  className,
  label,
  valueText,
  max,
  value,
  onChange,
  disabled,
}: {
  className?: string;
  label: string;
  valueText?: string;
  max: number;
  value: number;
  onChange: (step: number) => void;
  disabled?: boolean;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  // Animate only once the thumb has been measured and drawn where it belongs,
  // so opening never slides it in from the start.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setSettled(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);
  const shown = drag ?? value;
  const fraction = max > 0 ? shown / max : 0;
  const release = () => setDrag(null);
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      data-dragging={drag === null ? undefined : ""}
      data-animate={settled && drag === null ? "" : undefined}
      min={0}
      max={max}
      step={0.001}
      value={[shown]}
      disabled={disabled}
      onValueChange={([next = 0]) => {
        setDrag(next);
        const nearest = Math.round(next);
        if (nearest !== value) onChange(nearest);
      }}
      onValueCommit={release}
      onPointerUp={release}
      onKeyDown={(event) => {
        const target =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? max
              : KEY_STEPS[event.key] === undefined
                ? undefined
                : Math.min(max, Math.max(0, value + KEY_STEPS[event.key]!));
        if (target === undefined) return;
        // Whole steps from the keyboard, not the fine steps used for dragging.
        event.preventDefault();
        release();
        if (target !== value) onChange(target);
      }}
      className={cn(
        "group/slider relative flex h-9 w-full touch-none items-center select-none data-disabled:opacity-50",
        // Glide into place after a release or a key press, but follow the pointer exactly.
        "[&[data-animate]_span:has(>[role=slider])]:transition-[left] [&[data-animate]_span:has(>[role=slider])]:duration-150",
        className,
      )}
    >
      <SliderPrimitive.Track className="relative h-8 grow overflow-hidden rounded-full bg-muted ring-1 ring-foreground/10">
        {/* Ends at the thumb's centre, which Radix keeps inside the track. */}
        <span
          className="absolute inset-y-0 left-0 bg-info group-data-animate/slider:transition-[width] group-data-animate/slider:duration-150"
          style={{ width: `calc(${fraction * 100}% + ${(1 - 2 * fraction) * HALF_THUMB}px)` }}
        />
      </SliderPrimitive.Track>
      {max > 1 && (
        <div
          aria-hidden
          className="pointer-events-none absolute h-1.5"
          style={{ left: HALF_THUMB, right: HALF_THUMB }}
        >
          {Array.from({ length: max + 1 }, (_, index) => (
            <span
              key={index}
              style={{ left: `${(index / max) * 100}%` }}
              className={cn(
                "absolute size-1.5 -translate-x-1/2 rounded-full",
                index <= shown ? "bg-white/70" : "bg-muted-foreground/60",
              )}
            />
          ))}
        </div>
      )}
      <SliderPrimitive.Thumb
        aria-label={label}
        aria-valuetext={valueText}
        aria-valuenow={Math.round(shown)}
        className="block size-9 cursor-grab rounded-full border border-foreground/10 bg-white shadow-md outline-none focus-visible:ring-3 focus-visible:ring-info/40 active:cursor-grabbing disabled:pointer-events-none"
      />
    </SliderPrimitive.Root>
  );
}

export { Slider };

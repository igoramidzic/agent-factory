import type * as React from "react";
import { cn } from "cn";
import { Slider as SliderPrimitive } from "radix-ui";

/** A thick single-thumb slider with a dot at every step. */
function Slider({
  className,
  label,
  valueText,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & { label: string; valueText?: string }) {
  const min = props.min ?? 0;
  const max = props.max ?? 100;
  const step = props.step ?? 1;
  const dots = max > min ? Math.round((max - min) / step) + 1 : 0;
  const current = props.value?.[0] ?? props.defaultValue?.[0] ?? min;
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        "relative flex h-9 w-full touch-none items-center select-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-8 grow overflow-hidden rounded-full bg-muted ring-1 ring-foreground/10">
        <SliderPrimitive.Range className="absolute h-full bg-info" />
      </SliderPrimitive.Track>
      {dots > 2 && (
        // Inset by half the thumb: the thumb's centre stops between these edges.
        <div aria-hidden className="pointer-events-none absolute inset-x-[18px] h-1.5">
          {Array.from({ length: dots }, (_, index) => (
            <span
              key={index}
              style={{ left: `${(index / (dots - 1)) * 100}%` }}
              className={cn(
                "absolute size-1.5 -translate-x-1/2 rounded-full",
                min + index * step <= current ? "bg-white/70" : "bg-muted-foreground/60",
              )}
            />
          ))}
        </div>
      )}
      <SliderPrimitive.Thumb
        aria-label={label}
        aria-valuetext={valueText}
        className="block size-9 cursor-grab rounded-full border border-foreground/10 bg-white shadow-md transition-[box-shadow] outline-none focus-visible:ring-3 focus-visible:ring-info/40 active:cursor-grabbing disabled:pointer-events-none"
      />
    </SliderPrimitive.Root>
  );
}

export { Slider };

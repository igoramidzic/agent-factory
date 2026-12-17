import type * as React from "react";
import { cn } from "cn";
import { Slider as SliderPrimitive } from "radix-ui";

/** A single-thumb slider with a dot at every step. */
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
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        "relative flex h-6 w-full touch-none items-center select-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-2 grow overflow-hidden border bg-muted">
        <SliderPrimitive.Range className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      {dots > 2 && (
        <div aria-hidden className="pointer-events-none absolute inset-x-2 flex justify-between">
          {Array.from({ length: dots }, (_, index) => (
            <span key={index} className="size-1 bg-muted-foreground" />
          ))}
        </div>
      )}
      <SliderPrimitive.Thumb
        aria-label={label}
        aria-valuetext={valueText}
        className="block size-4 border border-foreground bg-background shadow-xs transition-[box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none"
      />
    </SliderPrimitive.Root>
  );
}

export { Slider };

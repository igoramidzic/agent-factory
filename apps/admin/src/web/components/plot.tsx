import { useCallback, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useNavigate } from "react-router";
import { beside, type Axis } from "@/lib/scale";
import { cn } from "@/lib/utils";

export interface Dot {
  x: number;
  y: number;
  /** The range in which it could be. */
  low?: number;
  high?: number;
  /** An outline. The legend says what is different about it. */
  open?: boolean;
  /** What it is, and its numbers. */
  name: string;
  facts: { label: string; value: string }[];
  /** Written beside it, where there is room. */
  label?: string;
  /** A short one, such as its number, right above its range. */
  above?: string;
  /** Where a click leads. */
  to?: string;
}

type Point = Pick<Dot, "x" | "y">;

/** So wide is a letter, about, and the plot until it was measured. */
const LETTER = 6.7;
const WIDTH = 600;
/** From one number above a dot to the next, in pixels. */
const NUMBER = 20;

/**
 * Dots between two axes, with lines through those that belong together. The one closest to the pointer
 * says its numbers, and the arrow keys go from one to the next.
 */
export function Plot({
  name,
  x,
  y,
  dots,
  lines = [],
  others = [],
  height = 160,
}: {
  /** For a screen reader. */
  name: string;
  x: Axis & { title: string };
  y: Axis & { title: string };
  dots: Dot[];
  lines?: Point[][];
  /** Lines of what is not the point here, to compare with. */
  others?: Point[][];
  /** In pixels. */
  height?: number;
}) {
  const [active, setActive] = useState<number>();
  const [width, setWidth] = useState(WIDTH);
  const measure = useCallback((plot: HTMLElement | null) => {
    if (!plot) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);
  const navigate = useNavigate();
  const order = dots.map((_, index) => index).sort((a, b) => dots[a]!.x - dots[b]!.x);
  const left = (value: number) => x.place(value) * 100;
  const top = (value: number) => (1 - y.place(value)) * 100;
  const path = (points: Point[]) =>
    points.map((point) => `${left(point.x)},${top(point.y)}`).join(" ");
  const shown = active === undefined ? undefined : dots[active];

  function closest(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const [atX, atY] = [event.clientX - box.left, event.clientY - box.top];
    const away = dots.map((dot) =>
      Math.hypot((left(dot.x) / 100) * box.width - atX, (top(dot.y) / 100) * box.height - atY),
    );
    if (away.length) setActive(away.indexOf(Math.min(...away)));
  }
  function move(event: KeyboardEvent) {
    if (event.key === "Escape") setActive(undefined);
    if (event.key === "Enter" && shown?.to) void navigate(shown.to);
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -dots.length, End: dots.length }[event.key];
    if (!step) return;
    event.preventDefault();
    setActive((at) => {
      const from = at === undefined ? (step > 0 ? -1 : dots.length) : order.indexOf(at);
      return order[Math.min(dots.length - 1, Math.max(0, from + step))];
    });
  }

  const named = dots.filter(({ label }) => label);
  const places = beside(
    named.map(({ x: at, y: value, low = value, high = value, label }) => ({
      x: x.place(at) * width,
      y: (top(value) / 100) * height,
      high: (top(high) / 100) * height,
      low: (top(low) / 100) * height,
      width: label!.length * LETTER,
    })),
    width,
    height,
  );

  // From the last one back, so that the newest always has its number.
  const numbered = order.reduceRight<number[]>((chosen, index) => {
    const next = chosen.at(-1);
    const room = next === undefined ? Infinity : x.place(dots[next]!.x) - x.place(dots[index]!.x);
    return dots[index]!.above && room * width >= NUMBER ? [...chosen, index] : chosen;
  }, []);

  return (
    <div
      role="group"
      aria-label={name}
      aria-roledescription="chart"
      tabIndex={0}
      onKeyDown={move}
      onBlur={() => setActive(undefined)}
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-[0.8125rem] outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span aria-hidden="true" className="col-span-2 pb-2 whitespace-nowrap text-muted-foreground">
        {y.title}
      </span>
      <div
        aria-hidden="true"
        className="relative text-right text-muted-foreground tabular-nums"
        style={{ height }}
      >
        {/* The widest one keeps the room. */}
        {y.ticks.map(({ at, label }) => (
          <span key={at} className="invisible block h-0">
            {label}
          </span>
        ))}
        {y.ticks.map(({ at, label }) => (
          <span
            key={at}
            className="absolute right-0 -translate-y-1/2"
            style={{ top: `${top(at)}%` }}
          >
            {label}
          </span>
        ))}
      </div>
      <div
        ref={measure}
        onPointerMove={closest}
        onPointerDown={closest}
        onPointerLeave={() => setActive(undefined)}
        onClick={() => shown?.to && void navigate(shown.to)}
        className={cn("relative", shown?.to && "cursor-pointer")}
        style={{ height }}
      >
        {y.ticks.map(({ at }) => (
          <div
            key={at}
            className="absolute -inset-x-1 border-t border-border"
            style={{ top: `${top(at)}%` }}
          />
        ))}
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible fill-none [&>*]:[vector-effect:non-scaling-stroke]"
        >
          {others.map((points, index) => (
            <polyline key={index} points={path(points)} className="stroke-chart-3 stroke-1" />
          ))}
          {lines.map((points, index) => (
            <polyline
              key={index}
              points={path(points)}
              strokeLinejoin="round"
              className="stroke-chart-1 stroke-2"
            />
          ))}
        </svg>
        {dots.map(({ x: at, y: value, low = value, high = value, open }, index) => (
          <div key={index} aria-hidden="true">
            {high > low && (
              <div
                className="absolute w-0.5 -translate-x-1/2 bg-chart-2"
                style={{ left: `${left(at)}%`, top: `${top(high)}%`, bottom: `${100 - top(low)}%` }}
              />
            )}
            <div
              className={cn(
                "absolute size-2 -translate-1/2 ring-2 ring-card",
                open ? "border-2 border-chart-1 bg-card" : "bg-chart-1",
                index === active && "size-3",
              )}
              style={{ left: `${left(at)}%`, top: `${top(value)}%` }}
            />
          </div>
        ))}
        {numbered.map((index) => {
          const { x: at, y: value, high = value, above } = dots[index]!;
          return (
            <span
              key={index}
              aria-hidden="true"
              className="absolute -mt-1.5 -translate-x-1/2 -translate-y-full leading-none font-medium tabular-nums [text-shadow:0_0_2px_var(--card),0_0_2px_var(--card),0_0_4px_var(--card)]"
              style={{ left: `${left(at)}%`, top: `${top(Math.max(value, high))}%` }}
            >
              {above}
            </span>
          );
        })}
        {named.map((dot, index) => {
          const place = places[index];
          return (
            place && (
              <span
                // Two can have the same name.
                key={index}
                aria-hidden="true"
                // The lines go on behind it, and it can still be read.
                className={cn(
                  "absolute -translate-y-1/2 whitespace-nowrap [text-shadow:0_0_2px_var(--card),0_0_2px_var(--card),0_0_4px_var(--card)]",
                  place.before ? "mr-2.5" : "ml-2.5",
                )}
                style={{
                  top: place.y,
                  ...(place.before
                    ? { right: `${100 - left(dot.x)}%` }
                    : { left: `${left(dot.x)}%` }),
                }}
              >
                {dot.label}
              </span>
            )
          );
        })}
        {shown && (
          <div
            className={cn(
              "pointer-events-none absolute z-20 grid gap-1 bg-popover px-3 py-2 whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-foreground/10",
              left(shown.x) > 50 ? "mr-3" : "ml-3",
              top(shown.y) > 50 && "-translate-y-full",
            )}
            style={{
              top: `${top(shown.y)}%`,
              ...(left(shown.x) > 50
                ? { right: `${100 - left(shown.x)}%` }
                : { left: `${left(shown.x)}%` }),
            }}
          >
            <span className="text-muted-foreground">{shown.name}</span>
            {shown.facts.map(({ label, value }) => (
              <span key={label} className="flex items-baseline gap-2">
                <span className="font-medium tabular-nums">{value}</span>
                <span className="text-muted-foreground">{label}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      <span />
      <div aria-hidden="true" className="relative mt-1.5 h-5 text-muted-foreground tabular-nums">
        {x.ticks.map(({ at, label }) => (
          <span
            key={at}
            className="absolute -translate-x-1/2 whitespace-nowrap"
            // One at the end stays within the chart.
            style={{
              left: `clamp(${label.length / 2}ch, ${left(at)}%, 100% - ${label.length / 2}ch)`,
            }}
          >
            {label}
          </span>
        ))}
      </div>
      <span />
      <span aria-hidden="true" className="text-center text-muted-foreground">
        {x.title}
      </span>
      <span role="status" className="sr-only">
        {shown &&
          `${shown.name}: ${shown.facts.map(({ label, value }) => `${value} ${label}`).join(", ")}`}
      </span>
    </div>
  );
}

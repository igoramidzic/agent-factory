import { cn } from "@/lib/utils";

/**
 * Six circles in a ring that slowly turns. Every other one is quiet, and the two sets of three
 * trade places: one gathers in the middle as the other opens out. They rest in the ring when
 * motion is reduced.
 */
function ThinkingMark() {
  return (
    <svg
      aria-hidden="true"
      data-slot="thinking-mark"
      viewBox="0 0 16 16"
      fill="currentColor"
      className="size-3.5 shrink-0 self-center motion-safe:animate-[spin_4.4s_linear_infinite]"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <g key={index} transform={`rotate(${index * 60} 8 8)`}>
          <circle
            cx="8"
            cy="2"
            r="1.9"
            opacity={index % 2 ? 0.45 : undefined}
            className="origin-center [transform-box:fill-box] motion-safe:animate-gather"
            // Half a round behind the others. Keep in step with `--animate-gather`.
            style={index % 2 ? { animationDelay: "-1.1s" } : undefined}
          />
        </g>
      ))}
    </svg>
  );
}

/** Says the agent is thinking, or what it is doing, where its next words will come. */
export function Thinking({
  className,
  label = "Thinking",
}: {
  className?: string;
  label?: string;
}) {
  return (
    <span className={cn("flex w-fit min-w-0 items-baseline gap-2 text-xs", className)}>
      <ThinkingMark />
      <span role="status" className="shimmer min-w-0 truncate">
        {label}
      </span>
    </span>
  );
}

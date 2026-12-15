import { cn } from "@/lib/utils";

/** How many of one's own tasks wait on an answer, as a small warning chip. Nothing at zero. */
export function NeedsYouCount({ count, className }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      data-slot="needs-you-count"
      className={cn(
        "inline-flex h-4 min-w-4 items-center justify-center bg-warning px-1 text-[0.625rem] leading-none font-semibold text-background tabular-nums",
        className,
      )}
    >
      {count}
      <span className="sr-only"> need{count === 1 ? "s" : ""} you</span>
    </span>
  );
}

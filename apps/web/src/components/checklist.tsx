import type { Checklist as List } from "@af/core/api-contract";
import { CircleCheckIcon, CircleDashedIcon, CircleIcon } from "lucide-react";
import { useState, type SVGProps } from "react";
import { Line, useGrowingLines } from "@/components/growing-lines";
import { useNow } from "@/hooks/use-now";
import { formatElapsed } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `paused`: the turn goes on, but nothing moves right now. `over`: what is open stays open. */
type State = "working" | "paused" | "over";

/** Three dots in a circle that hop one after another. They rest when motion is reduced. */
function CurrentMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" {...props}>
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
      {[7.5, 12, 16.5].map((cx, index) => (
        <circle
          key={cx}
          cx={cx}
          cy="12"
          r="1.6"
          fill="currentColor"
          className="motion-safe:animate-hop"
          style={{ animationDelay: index * 180 + "ms" }}
        />
      ))}
    </svg>
  );
}

const MARKS = {
  done: { icon: CircleCheckIcon, name: "Done", className: "fill-muted-foreground text-background" },
  current: { icon: CurrentMark, name: "In progress", className: "" },
  paused: { icon: CircleIcon, name: "In progress", className: "" },
  open: { icon: CircleDashedIcon, name: "Not started", className: "text-muted-foreground/70" },
  left: { icon: CircleDashedIcon, name: "Not finished", className: "text-muted-foreground/70" },
};

/**
 * The steps the agent set out to take in a turn, checked off as it goes. `arriving`: it came in
 * while the chat was open, so it starts as an empty box that grows with each line.
 */
export function Checklist({
  checklist: { intro, steps, done },
  state,
  arriving = false,
}: {
  checklist: List;
  state: State;
  arriving?: boolean;
}) {
  // Set as it comes in. After that it is no longer new to the chat.
  const [entering] = useState(arriving);
  // The opening line counts as one, also where there is none.
  const delay = useGrowingLines(steps.length + 1, entering);
  return (
    <section
      aria-label="Checklist"
      className={cn(
        "min-w-0 border border-input px-3.5 py-3 text-[0.9375rem]/relaxed wrap-anywhere",
        entering && "animate-reveal",
      )}
    >
      {intro && (
        <Line as="p" delay={delay(0)}>
          {intro}
        </Line>
      )}
      <ol>
        {steps.map((step, index) => {
          const current = state !== "over" && index === done;
          const mark =
            index < done
              ? MARKS.done
              : current
                ? MARKS[state === "working" ? "current" : "paused"]
                : MARKS[state === "over" ? "left" : "open"];
          return (
            <Line
              key={index}
              as="li"
              delay={delay(index + 1)}
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex min-w-0 items-start gap-2.5",
                // Its room holds the space above it, so an empty box has none.
                index > 0 ? "pt-2" : intro && "pt-2.5",
                !current && "text-muted-foreground",
              )}
            >
              <mark.icon
                aria-hidden="true"
                className={cn("h-lh w-4 shrink-0 [&>path]:fill-none", mark.className)}
              />
              <span className="min-w-0">
                <span className="sr-only">{mark.name}: </span>
                {step}
              </span>
            </Line>
          );
        })}
      </ol>
    </section>
  );
}

/** How long the turn has been at it. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow();
  return (
    <span className="shrink-0 text-xs text-muted-foreground/70 tabular-nums">
      {formatElapsed(now - Date.parse(since))}
    </span>
  );
}

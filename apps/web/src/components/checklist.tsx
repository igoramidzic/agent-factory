import type { Checklist as List } from "@af/core/api-contract";
import { CircleCheckIcon, CircleDashedIcon, CircleIcon, LoaderCircleIcon } from "lucide-react";
import { useNow } from "@/hooks/use-now";
import { formatElapsed } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `paused`: the turn goes on, but nothing moves right now. `over`: what is open stays open. */
type State = "working" | "paused" | "over";

const MARKS = {
  done: { icon: CircleCheckIcon, name: "Done", className: "fill-muted-foreground text-background" },
  current: { icon: LoaderCircleIcon, name: "In progress", className: "motion-safe:animate-spin" },
  paused: { icon: CircleIcon, name: "In progress", className: "" },
  open: { icon: CircleDashedIcon, name: "Not started", className: "text-muted-foreground/70" },
  left: { icon: CircleDashedIcon, name: "Not finished", className: "text-muted-foreground/70" },
};

/** The steps the agent set out to take in a turn, checked off as it goes. */
export function Checklist({
  checklist: { intro, steps, done },
  state,
}: {
  checklist: List;
  state: State;
}) {
  return (
    <section
      aria-label="Checklist"
      className="grid min-w-0 grid-cols-1 gap-2.5 border border-input px-3.5 py-3 text-sm wrap-anywhere"
    >
      {intro && <p>{intro}</p>}
      <ol className="grid grid-cols-1 gap-2">
        {steps.map((step, index) => {
          const current = state !== "over" && index === done;
          const mark =
            index < done
              ? MARKS.done
              : current
                ? MARKS[state === "working" ? "current" : "paused"]
                : MARKS[state === "over" ? "left" : "open"];
          return (
            <li
              key={index}
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex min-w-0 items-start gap-2.5",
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
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** How long the turn has been at it. */
export function Elapsed({ since, className }: { since: string; className?: string }) {
  const now = useNow();
  return (
    <span className={cn("shrink-0 text-xs text-muted-foreground/70 tabular-nums", className)}>
      {formatElapsed(now - Date.parse(since))}
    </span>
  );
}

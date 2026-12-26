import type { Checklist as List } from "@af/core/api-contract";
import { CircleCheckIcon, CircleDashedIcon, CircleIcon } from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type AriaAttributes,
  type ReactNode,
  type SVGProps,
} from "react";
import { RevealGrew } from "@/components/reveal";
import { useNow } from "@/hooks/use-now";
import { formatElapsed } from "@/lib/format";
import { cn, reducedMotion } from "@/lib/utils";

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

/** How long a line takes to make its room, and how long after the one before it. */
const LINE_MS = 300;
const NEXT_LINE_MS = 220;

/** Room for a line, which opens from nothing after `delay`. Undefined: it is there at once. */
function Line({
  as: Tag,
  delay,
  className,
  children,
  ...props
}: {
  as: "p" | "li";
  delay: number | undefined;
  className?: string | undefined;
  children: ReactNode;
} & AriaAttributes) {
  // Set as it comes in. A later change to the list must not start it again.
  const [entering] = useState(delay);
  return (
    <Tag
      {...props}
      className={cn("grid min-w-0", entering !== undefined && "motion-safe:animate-unfold")}
      style={
        entering === undefined
          ? undefined
          : { animationDuration: LINE_MS + "ms", animationDelay: entering + "ms" }
      }
    >
      <span className="block min-h-0 min-w-0 overflow-hidden">
        <span className={cn("block", className)}>{children}</span>
      </span>
    </Tag>
  );
}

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
  // The lines on screen so far, the opening one included. Those added to them come in after.
  const shown = useRef(arriving ? 0 : Infinity);
  const growsUntil = useRef(0);
  const grew = useContext(RevealGrew);
  useEffect(() => {
    const added = steps.length + 1 - shown.current;
    shown.current = steps.length + 1;
    if (added > 0 && !reducedMotion())
      growsUntil.current = performance.now() + added * NEXT_LINE_MS + LINE_MS;
    if (!grew || performance.now() >= growsUntil.current) return;
    // A reader at the end of the chat stays there, frame by frame, as the box grows.
    let frame = requestAnimationFrame(function follow() {
      grew();
      if (performance.now() < growsUntil.current) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [steps.length, grew]);
  const delay = (line: number) =>
    line < shown.current ? undefined : (line - shown.current + 1) * NEXT_LINE_MS;
  return (
    <section
      aria-label="Checklist"
      className={cn(
        "min-w-0 border border-input px-3.5 py-3 text-[0.9375rem]/relaxed wrap-anywhere",
        arriving && "animate-reveal",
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

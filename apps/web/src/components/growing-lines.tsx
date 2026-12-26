import {
  useContext,
  useEffect,
  useRef,
  useState,
  type AriaAttributes,
  type ReactNode,
} from "react";
import { EndHeld, RevealGrew } from "@/components/reveal";
import { cn, reducedMotion } from "@/lib/utils";

/** How long a line takes to make its room, and how long after the one before it. */
const LINE_MS = 300;
const NEXT_LINE_MS = 220;

/**
 * For a box that opens one line after another, so the chat moves up smoothly and not in a jump.
 * Gives the delay of each `Line` by its number. `arriving`: the box came in while the chat was
 * open. Otherwise its lines are there at once, and only those added later come in.
 */
export function useGrowingLines(count: number, arriving: boolean) {
  // The lines on screen so far. Those added to them come in after.
  const shown = useRef(arriving ? 0 : Infinity);
  const growsUntil = useRef(0);
  /** How long the newest lines take, from the first frame that has them. */
  const starting = useRef(0);
  const grew = useContext(RevealGrew);
  useEffect(() => {
    const added = count - shown.current;
    shown.current = count;
    if (added > 0 && !reducedMotion()) starting.current = added * NEXT_LINE_MS + LINE_MS;
    if (!grew || (!starting.current && performance.now() >= growsUntil.current)) return;
    // A reader at the end of the chat stays there, frame by frame, as the box grows.
    let frame = requestAnimationFrame(function follow() {
      if (starting.current) growsUntil.current = performance.now() + starting.current;
      starting.current = 0;
      grew();
      if (performance.now() < growsUntil.current) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [count, grew]);
  return (line: number) =>
    line < shown.current ? undefined : (line - shown.current + 1) * NEXT_LINE_MS;
}

/** Room for a line, which opens from nothing after `delay`. Undefined: it is there at once. */
export function Line({
  as: Tag,
  delay,
  className,
  children,
  ...props
}: {
  as: "p" | "li" | "h2" | "div";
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

/** One thing under the newest reply. It opens its room once that has been typed out. */
export function GrowingRow(props: { arriving: boolean; children: ReactNode }) {
  return useContext(EndHeld) ? null : <OpenRow {...props} />;
}

function OpenRow({ arriving, children }: { arriving: boolean; children: ReactNode }) {
  const delay = useGrowingLines(1, arriving);
  return (
    <Line as="div" delay={delay(0)}>
      {children}
    </Line>
  );
}

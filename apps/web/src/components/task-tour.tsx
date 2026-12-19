import {
  ArrowRightIcon,
  CheckIcon,
  CodeXmlIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MousePointer2Icon,
  PackageIcon,
  ScanSearchIcon,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { SuggestionBadge } from "@/components/task-suggestions";
import { Button } from "@/components/ui/button";
import type { TaskTour } from "@/hooks/use-task-tour";
import { cardDelay, MOVING, OPENING, SENDING, type StepId, type TourStep } from "@/lib/task-tour";
import { cn, reducedMotion } from "@/lib/utils";

/** Space between the lit element and the outline around it. Stages sit close together. */
const MARGIN = 6;
const STAGE_MARGIN = 3;
/** From the lit element to the card, and from the card to the edge of the window. */
const GAP = 16;
const EDGE = 12;
/** The arrow's own height, which Radix adds to the gap. */
const ARROW = 12;
/** How long the page keeps moving up to make room for a card: what it shows may still be loading. */
const FIT_MS = 2000;
/** On a narrow window a bar stays put over the page as it scrolls. */
const HEADER = 56;
/** A new page is shown whole for a moment, before everything but one element dims. */
const SETTLE_MS = 900;

/** The room a card takes up below the element it describes. */
const spaceFor = (card: HTMLElement) => GAP + ARROW + card.offsetHeight + EDGE + 1;

const find = (target: string) => document.querySelector<HTMLElement>(`[data-tour="${target}"]`);

function Part({ icon: Icon, label, delay }: { icon: LucideIcon; label: string; delay: number }) {
  return (
    <span
      className="flex items-center gap-1.5 border border-input bg-card px-2 py-1 motion-safe:animate-arrive"
      style={{ animationDelay: `${delay}ms` }}
    >
      <Icon className="size-3.5 shrink-0" /> {label}
    </span>
  );
}

/** What the words describe, for the ideas that are not on screen. */
function Drawing({ step }: { step: StepId }) {
  if (step === "container")
    return (
      <div
        aria-hidden="true"
        className="relative mt-1 flex flex-wrap gap-1.5 border border-dashed border-foreground/40 px-3 pt-4 pb-3 text-[0.75rem] font-medium"
      >
        <span className="absolute -top-2 left-2 bg-popover px-1 font-mono text-[0.6875rem] font-normal text-muted-foreground">
          box
        </span>
        <Part icon={GitBranchIcon} label="Your code" delay={2800} />
        <Part icon={PackageIcon} label="Dependencies" delay={4400} />
        <Part icon={CodeXmlIcon} label="Agent" delay={6600} />
      </div>
    );
  if (step === "review")
    return (
      <div aria-hidden="true" className="flex items-center gap-2 text-[0.75rem] font-medium">
        <Part icon={CodeXmlIcon} label="Writes" delay={300} />
        <ArrowRightIcon className="size-3.5 text-muted-foreground" />
        <Part icon={ScanSearchIcon} label="Reviews" delay={900} />
      </div>
    );
  if (step === "publish")
    return (
      <div aria-hidden="true" className="flex items-center gap-2 text-[0.75rem] font-medium">
        <Part icon={GitBranchIcon} label="Branch" delay={600} />
        <ArrowRightIcon className="size-3.5 text-muted-foreground" />
        <Part icon={GitPullRequestIcon} label="Merge request" delay={2400} />
      </div>
    );
  return null;
}

const FIXES = [
  ["comment", "Makes the change and replies to the reviewer"],
  ["conflict", "Merges the target branch in and resolves it"],
  ["security", "Fixes what the failed check found"],
] as const;

/** The kinds of suggestion, and what starting a task does about each. */
function Fixes() {
  return (
    <dl className="grid gap-2 border-t pt-3">
      {FIXES.map(([kind, fix]) => (
        <div key={kind} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[8rem_1fr]">
          <dt className="flex">
            <SuggestionBadge kind={kind} />
          </dt>
          <dd>{fix}</dd>
        </div>
      ))}
    </dl>
  );
}

const CURSOR_MS = 1100;
const CLICK_MS = 450;

/** A pointer that travels from one element to another and clicks it. */
function Cursor({ from, to, onClicked }: { from: string; to: string; onClicked: () => void }) {
  const pointer = useRef<HTMLDivElement>(null);
  const [clicking, setClicking] = useState(false);
  const clicked = useRef(onClicked);
  useEffect(() => {
    clicked.current = onClicked;
  });
  useEffect(() => {
    const middle = (target: string) => {
      const box = find(target)?.getBoundingClientRect() ?? new DOMRect();
      return `translate(${box.left + box.width / 2}px, ${box.top + box.height / 2}px)`;
    };
    pointer.current?.animate(
      [
        { transform: middle(from), opacity: 0 },
        { transform: middle(from), opacity: 1, offset: 0.15 },
        { transform: middle(to), opacity: 1 },
      ],
      { duration: CURSOR_MS, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "both" },
    );
    const press = setTimeout(() => setClicking(true), CURSOR_MS + 100);
    const go = setTimeout(() => clicked.current(), CURSOR_MS + 100 + CLICK_MS);
    return () => {
      clearTimeout(press);
      clearTimeout(go);
    };
  }, [from, to]);
  return (
    <div ref={pointer} aria-hidden="true" className="pointer-events-none fixed top-0 left-0 z-50">
      {clicking && (
        <span className="absolute -top-4 -left-4 size-8 animate-ping rounded-full bg-foreground/40 [animation-duration:450ms] [animation-iteration-count:1]" />
      )}
      <MousePointer2Icon
        className={cn(
          "relative size-6 origin-top-left fill-foreground stroke-background drop-shadow-md transition-transform duration-150",
          clicking && "scale-85",
        )}
      />
    </div>
  );
}

function Card({ tour, step }: { tour: TaskTour; step: TourStep }) {
  return (
    <>
      {/* On the edge away from the arrow. */}
      <div aria-hidden="true" className={cn("flex gap-0.5", step.side !== "top" && "order-last")}>
        {Array.from({ length: tour.total }, (_, index) => (
          <span
            key={index}
            className={cn("h-1 flex-1", index <= tour.index ? "bg-foreground" : "bg-muted")}
          />
        ))}
      </div>
      <div className="grid gap-4 p-4">
        <div className="grid gap-1.5">
          <h2 id="tour-title" className="text-sm font-semibold tracking-tight">
            {step.title}
          </h2>
          <p id="tour-body" className="leading-relaxed text-pretty text-muted-foreground">
            {step.body}
          </p>
        </div>
        <Drawing step={step.id} />
        {step.id === "gitlab" && <Fixes />}
        <div className="flex min-h-8 items-center gap-1">
          <span className="sr-only">
            Step {tour.index + 1} of {tour.total}
          </span>
          <div className="ml-auto flex items-center gap-1">
            {tour.back && (
              <Button variant="ghost" onClick={tour.back}>
                Back
              </Button>
            )}
            {!step.manual && (
              <Button data-tour-next onClick={tour.next}>
                {step.next ?? "Next"}
                {tour.last ? (
                  <CheckIcon data-icon="inline-end" />
                ) : (
                  <ArrowRightIcon data-icon="inline-end" />
                )}
              </Button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/** Lights up one element of the page at a time, with a card beside it that says what it is. */
export function TourGuide({ tour }: { tour: TaskTour }) {
  return tour.step && <Guide tour={tour} step={tour.step} />;
}

type Box = Record<"left" | "top" | "right" | "bottom", number>;

/** The nearest part of the page that scrolls the element: the window itself never does. */
function scrollerOf(element: HTMLElement): HTMLElement | undefined {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
  }
  return undefined;
}

/** The outline around a step's element, inside the window. */
function outline(element: HTMLElement, { live }: TourStep): Box {
  const box = element.getBoundingClientRect();
  const margin = live ? STAGE_MARGIN : MARGIN;
  return {
    left: Math.max(2, box.left - margin),
    top: box.top - margin,
    right: Math.min(document.documentElement.clientWidth - 2, box.right + margin),
    bottom: box.bottom + margin,
  };
}

/** Part of the way from one outline to the other, slow at both ends. */
function between(from: Box, to: Box, done: number): Box {
  const eased = done < 0.5 ? 4 * done ** 3 : 1 - (2 - 2 * done) ** 3 / 2;
  const mix = (side: keyof Box) => from[side] + (to[side] - from[side]) * eased;
  return { left: mix("left"), top: mix("top"), right: mix("right"), bottom: mix("bottom") };
}

function Guide({ tour, step }: { tour: TaskTour; step: TourStep }) {
  const { leaving } = tour;
  const shade = useRef<HTMLDivElement>(null);
  const light = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  /** The step whose element the light is on, and where that was last. */
  const lit = useRef<{ step: TourStep; box: Box }>(undefined);
  /** The step the card is about. The light gets to a new one first. */
  const [shown, setShown] = useState<TourStep>();

  useEffect(() => {
    let frame = 0;
    const { page, target, id, live, side } = step;
    const started = performance.now();
    const before = lit.current;
    const still = reducedMotion();
    const travels = !still && before?.step.page === page && before.step.id !== id;
    // When the light sets off, and when it is there.
    let leaves = 0;
    if (travels) leaves = cardDelay(step) - MOVING.travel;
    else if (before && before.step.page !== page) leaves = SETTLE_MS;
    if (!still && !before && id === "request") leaves = OPENING.light;
    if (!still && before?.step.page === "list" && id === "asked") leaves = SENDING.light;
    const arrives = leaves + (travels ? MOVING.travel : 0);
    let from: Box | undefined;
    let there = false;

    const place = (box: Box) => {
      if (!light.current || !shade.current) return;
      const { left, top, right, bottom } = box;
      Object.assign(light.current.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      });
      // The whole screen, with the lit element cut out of it.
      shade.current.style.clipPath = `polygon(evenodd, 0px 0px, 100vw 0px, 100vw 100vh, 0px 100vh, 0px 0px, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`;
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const elapsed = performance.now() - started;
      const element = find(target);
      if (!element || elapsed < leaves) {
        // Stay with the last element, which can still move, until it is time to go.
        const last = travels && find(before.step.target);
        if (last) place((before.box = outline(last, before.step)));
        return;
      }
      if (!from) {
        from = before?.box ?? outline(element, step);
        const { top, bottom } = element.getBoundingClientRect();
        if (top < HEADER || bottom > window.innerHeight)
          element.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      }
      if (elapsed >= arrives && !there) {
        there = true;
        setShown(step);
      }
      if (there && !live && side !== "top" && card.current) {
        // On a small screen, move the element up if that lets the whole card fit under it.
        const box = element.getBoundingClientRect();
        const over = box.bottom + spaceFor(card.current) - window.innerHeight;
        const fits = over > 0 && over <= box.top - HEADER - MARGIN;
        if (fits && elapsed < arrives + FIT_MS)
          scrollerOf(element)?.scrollBy(0, still ? over : Math.ceil(over / 4));
      }
      const to = outline(element, step);
      const box = there || !travels ? to : between(from, to, (elapsed - leaves) / MOVING.travel);
      lit.current = { step, box };
      place(box);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [step]);

  const anchor = useRef({
    getBoundingClientRect: () => new DOMRect(),
  });
  useEffect(() => {
    if (!shown) return;
    let last = new DOMRect();
    anchor.current.getBoundingClientRect = () => {
      // A card on its way out stays put when its element is already gone.
      const box = find(shown.target)?.getBoundingClientRect();
      if (!box) return last;
      // Without room beside the element, let the card cover some of it, not leave the screen.
      const space = card.current ? spaceFor(card.current) : 0;
      if (shown.side === "top") {
        const top = Math.min(box.bottom, Math.max(box.top, space));
        return (last = new DOMRect(box.left, top, box.width, box.bottom - top));
      }
      const room = window.innerHeight - space;
      const bottom = Math.max(box.top, Math.min(box.bottom, room));
      return (last = new DOMRect(box.left, box.top, box.width, bottom - box.top));
    };
  }, [shown]);

  // While something else is going on, the whole page shows.
  const paused = leaving || tour.typing || tour.sending || tour.finishing;
  const ready = shown?.id === step.id && !paused;
  // Between steps on one page the light stays on and travels.
  const on = shown?.page === step.page && !paused;
  return (
    <>
      <div
        ref={shade}
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed inset-0 z-30 transition-[opacity,background-color] duration-500",
          // While the task works, what it is doing has to stay readable.
          shown?.live ? "bg-background/45" : "bg-background/75",
          (!on || shown.bare) && "opacity-0",
        )}
      />
      <div
        ref={light}
        aria-hidden="true"
        // The merge request button is there to be clicked, so let that count.
        onClick={ready && step.id === "result" ? tour.next : undefined}
        className={cn(
          "fixed z-30 border-2 border-foreground shadow-[0_0_0_5px_color-mix(in_oklab,var(--foreground)_14%,transparent)] transition-opacity duration-300",
          !on && "opacity-0",
          ready && step.id === "result" ? "cursor-pointer" : "pointer-events-none",
        )}
      >
        {ready && step.manual && !tour.picking && (
          <span className="absolute -inset-0.5 outline-2 outline-foreground motion-safe:animate-beacon motion-reduce:hidden" />
        )}
      </div>
      {leaving && <Cursor from="result" to="nav/tasks" onClicked={tour.arrive} />}
      {shown && !shown.bare && (
        <Popover.Root key={shown.id} open={ready && !tour.picking}>
          <Popover.Anchor virtualRef={anchor} />
          <Popover.Portal>
            <Popover.Content
              ref={(content) => {
                card.current = content;
                if (!content) return;
                // Where there is no room beside the card, the activity starts below it.
                const observer = new ResizeObserver(() =>
                  document.documentElement.style.setProperty(
                    "--tour-height",
                    `${content.offsetHeight + GAP}px`,
                  ),
                );
                observer.observe(content);
                return () => {
                  observer.disconnect();
                  card.current = null;
                };
              }}
              side={shown.side ?? "bottom"}
              align={shown.align ?? "start"}
              sideOffset={GAP}
              alignOffset={-MARGIN}
              collisionPadding={EDGE}
              updatePositionStrategy="always"
              aria-labelledby="tour-title"
              aria-describedby="tour-body"
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                if (!(event.currentTarget instanceof HTMLElement)) return;
                const button = shown.manual
                  ? find(shown.target)?.querySelector("button")
                  : event.currentTarget.querySelector<HTMLElement>("[data-tour-next]");
                if (shown.manual) button?.setAttribute("aria-describedby", "tour-body");
                button?.focus({ preventScroll: true });
              }}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onInteractOutside={(event) => event.preventDefault()}
              onEscapeKeyDown={(event) => event.preventDefault()}
              className={cn(
                "z-50 flex max-w-[calc(100vw-1.5rem)] flex-col border border-foreground/30 bg-popover text-xs text-popover-foreground shadow-[0_12px_40px_-8px_rgb(0_0_0/0.35)] outline-none fill-mode-both data-[state=closed]:pointer-events-none motion-safe:duration-300 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[side=bottom]:data-[state=closed]:slide-out-to-top-2 motion-safe:data-[side=bottom]:data-[state=open]:slide-in-from-top-2 motion-safe:data-[side=top]:data-[state=closed]:slide-out-to-bottom-2 motion-safe:data-[side=top]:data-[state=open]:slide-in-from-bottom-2 dark:shadow-black/70",
                shown.id === "gitlab" ? "w-[31rem]" : "w-[23rem]",
              )}
            >
              <Popover.Arrow asChild>
                <span className="block size-3 -translate-y-[7px] rotate-45 border-r border-b border-foreground/30 bg-popover" />
              </Popover.Arrow>
              <Card tour={tour} step={shown} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  );
}

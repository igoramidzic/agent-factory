import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Navigate, useOutletContext } from "react-router";
import { ChatComposer } from "@/components/chat-composer";
import { TaskView } from "@/components/task-view";
import type { TaskTour } from "@/hooks/use-task-tour";
import { buildTimeline, stageTiming, summarize } from "@/lib/activity";
import { practiceClock, practiceTask } from "@/lib/practice-task";
import { cardDelay, SENDING, type SentFrom, type TourStep } from "@/lib/task-tour";
import { cn, reducedMotion } from "@/lib/utils";

/** Plays the step's part of the task, then holds there for as long as it takes to read. */
function usePracticeClock({ id: step, arrives }: TourStep): number {
  const [clock, setClock] = useState({ step, seconds: practiceClock(step, 0) });
  useEffect(() => {
    // It waits for the card that explains it.
    const started = performance.now() + (reducedMotion() ? 0 : cardDelay({ arrives }));
    const end = practiceClock(step, Infinity);
    const tick = () => {
      const seconds = reducedMotion() ? end : practiceClock(step, performance.now() - started);
      setClock({ step, seconds });
      if (seconds >= end) clearInterval(timer);
    };
    const timer = setInterval(tick, 100);
    tick();
    return () => clearInterval(timer);
  }, [step, arrives]);
  // The step before may have left the clock elsewhere.
  return clock.step === step ? clock.seconds : practiceClock(step, 0);
}

/** Turns the composer, as it was when sent, into the message on this page. */
function useSentFrom(from: SentFrom | null) {
  const page = useRef<HTMLDivElement>(null);
  const [start] = useState(from);
  useLayoutEffect(() => {
    const request = page.current?.querySelector<HTMLElement>("[data-tour=asked]");
    const message = request?.lastElementChild;
    const label = request?.firstElementChild;
    if (!start || !label || !(message instanceof HTMLElement) || reducedMotion()) return;
    const { left, top, width, height } = message.getBoundingClientRect();
    const style = getComputedStyle(message);
    const end: Keyframe = {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
      padding: style.padding,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
    };
    // A copy makes the move, so that nothing on the page shifts around it.
    const copy = message.cloneNode(true) as HTMLElement;
    copy.inert = true;
    Object.assign(copy.style, { position: "fixed", zIndex: "20", overflow: "hidden" });
    document.body.append(copy);
    message.style.visibility = "hidden";
    const land = () => {
      copy.remove();
      message.style.visibility = "";
    };
    const timing = { duration: SENDING.move, fill: "both" } as const;
    const move = copy.animate([start, end], {
      ...timing,
      easing: "cubic-bezier(0.65, 0, 0.35, 1)",
    });
    const name = label.animate([{ opacity: 0 }, { opacity: 0, offset: 0.8 }, { opacity: 1 }], {
      ...timing,
      fill: "backwards",
    });
    move.onfinish = land;
    return () => {
      move.cancel();
      name.cancel();
      land();
    };
  }, [start]);
  return page;
}

/** The page itself keeps still, so that what the guide points at does too. */
const STILL =
  "[&>[data-slot=task-page]]:h-[calc(100dvh-var(--header-height))] [&>[data-slot=task-page]]:min-h-0 [&_[data-slot=task-history]]:relative [&_[data-slot=task-history]]:min-h-0 [&_[data-slot=task-history]]:overflow-x-hidden [&_[data-slot=task-history]]:overflow-y-auto [&_[data-slot=task-history]]:[scrollbar-width:none]";

/** What the steps before the work starts leave out, hidden in place so that nothing moves. */
const PARTS =
  "[&_[data-tour=progress]]:transition-[opacity,translate,visibility] [&_[data-tour=progress]]:delay-300 [&_[data-tour=progress]]:duration-700 [&_[data-slot=task-history]]:transition-colors [&_[data-slot=task-history]]:duration-700";
const NO_PROGRESS =
  "[&_[data-tour=progress]]:invisible [&_[data-tour=progress]]:translate-y-3 [&_[data-tour=progress]]:opacity-0";
const NO_ACTIVITY =
  "[&_[data-slot=task-history]]:border-transparent [&_[data-slot=task-history]]:bg-transparent [&_[data-slot=task-history]>:not([data-tour=asked])]:invisible [&_[data-slot=task-history]+*]:invisible";

export function PracticePage() {
  const tour = useOutletContext<TaskTour>();
  if (!tour.step) return <Navigate to="/tasks" replace />;
  return <Practice tour={tour} step={tour.step} />;
}

function Practice({ tour, step }: { tour: TaskTour; step: TourStep }) {
  const { task, events, now } = practiceTask(tour.startedAt, usePracticeClock(step));
  // The clock ticks far more often than anything happens.
  const items = useMemo(() => buildTimeline(events), [events.length, tour.startedAt]);
  const activity = summarize(events);
  const page = useSentFrom(step.id === "asked" ? tour.sentFrom : null);
  // The heading follows the request in, the first time.
  const [arriving] = useState(step.id === "asked");
  // Only the activity scrolls, to keep the newest in view.
  useEffect(() => {
    const history = page.current?.querySelector("[data-slot=task-history]");
    history?.scrollTo({
      top: history.scrollHeight,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  }, [page, step.id, events.length]);

  return (
    <div
      ref={page}
      style={{ "--heading-delay": `${SENDING.heading}ms` } as CSSProperties}
      className={cn(
        STILL,
        PARTS,
        !tour.shows("stages") && NO_PROGRESS,
        !tour.shows("container") && NO_ACTIVITY,
        step.live && "max-md:[&_[data-slot=task-history]]:pt-(--tour-height)",
        arriving &&
          "motion-safe:[&_[data-tour=heading]]:animate-enter motion-safe:[&_[data-tour=heading]]:[animation-delay:var(--heading-delay)]",
      )}
    >
      <TaskView
        task={task}
        now={now}
        step={activity.step}
        timing={stageTiming(task, events, now)}
        activity={activity}
        items={items}
        loading={false}
        error={null}
        cancelling={false}
        onCancel={tour.shows("steer") ? () => undefined : undefined}
        details={null}
      >
        {/* Its place is kept from the start, where there is room, so nothing moves for it. */}
        <div
          data-tour="message"
          className={
            tour.shows("steer")
              ? "motion-safe:animate-enter motion-safe:[animation-delay:300ms]"
              : "invisible max-md:hidden"
          }
        >
          <ChatComposer
            value=""
            onChange={() => undefined}
            onSend={() => undefined}
            label="Message the agents"
            placeholder={task.status === "completed" ? "Ask for a follow-up…" : "Steer the agents…"}
            busy={false}
          />
        </div>
      </TaskView>
    </div>
  );
}

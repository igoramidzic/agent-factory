import { useEffect, useRef, useState } from "react";
import { RepoPicker, type RepoGroup } from "@/components/repo-picker";
import { ComposerBox, SendButton } from "@/components/task-composer";
import type { TaskTour } from "@/hooks/use-task-tour";
import { PRACTICE_PROMPT, PRACTICE_REPO } from "@/lib/practice-task";
import { OPENING, SENDING, type SentFrom } from "@/lib/task-tour";
import { cn, reducedMotion } from "@/lib/utils";

const GROUPS: RepoGroup[] = [
  {
    heading: "Practice",
    choices: [
      {
        key: PRACTICE_REPO,
        slug: PRACTICE_REPO,
        description: "A pretend shop, just for this tour",
      },
    ],
  },
];

/** Writes the request out, a letter at a time, then moves the tour on. */
function useTyped(text: string, tour: TaskTour) {
  const [length, setLength] = useState(0);
  const { typing, next } = tour;
  const done = useRef(next);
  useEffect(() => {
    done.current = next;
  });
  useEffect(() => {
    if (!typing) return;
    const instant = reducedMotion();
    const started = performance.now();
    let pause: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      const typed = instant ? text.length : Math.floor((performance.now() - started) / 24);
      setLength(typed);
      if (typed < text.length) return;
      clearInterval(timer);
      pause = setTimeout(() => done.current(), 400);
    }, 24);
    return () => {
      clearInterval(timer);
      clearTimeout(pause);
      setLength(0);
    };
  }, [text, typing]);
  if (tour.step?.id !== "request") return text;
  return typing ? text.slice(0, length) : "";
}

/** How the composer looks now, for the next page to start from. */
function lookOf(box: HTMLElement): SentFrom {
  const { left, top, width, height } = box.getBoundingClientRect();
  const { backgroundColor, borderColor } = getComputedStyle(box);
  const { padding, fontSize, lineHeight } = getComputedStyle(box.querySelector("textarea") ?? box);
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    padding,
    fontSize,
    lineHeight,
    backgroundColor,
    borderColor,
  };
}

/** The composer with the tour's request in it. The person's own draft is left alone. */
export function PracticeComposer({ tour }: { tour: TaskTour }) {
  const form = useRef<HTMLFormElement>(null);
  const prompt = useTyped(PRACTICE_PROMPT, tour);
  const asking = tour.step?.id === "request";
  const waiting = asking && !tour.typing;
  // Coming back to it from a later step, the composer is simply there.
  const [opening] = useState(asking);
  const chosen = tour.shows("send");

  // Once it is in place, so that a key press is enough to start.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(
      () => form.current?.querySelector("textarea")?.focus({ preventScroll: true }),
      opening && !reducedMotion() ? OPENING.light : 0,
    );
    return () => clearTimeout(timer);
  }, [waiting, opening]);

  const { sending, sent } = tour;
  const done = useRef(sent);
  useEffect(() => {
    done.current = sent;
  });
  useEffect(() => {
    const box = form.current?.querySelector<HTMLElement>("[data-tour=composer]");
    if (!sending || !box) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const still = reducedMotion();
    // The buttons go first, so that only the words are left to move.
    const fades = [...box.querySelectorAll("[data-tour]")].map((control) =>
      control.animate([{ opacity: 1 }, { opacity: 0 }], {
        delay: still ? 0 : SENDING.busy,
        duration: still ? 0 : SENDING.fade,
        fill: "both",
      }),
    );
    const timer = setTimeout(
      () => done.current(lookOf(box)),
      still ? 0 : SENDING.busy + SENDING.fade,
    );
    return () => {
      clearTimeout(timer);
      fades.forEach((fade) => fade.cancel());
    };
  }, [sending]);

  return (
    <form
      ref={form}
      aria-label="Start a practice task"
      className={opening ? "motion-safe:animate-enter" : undefined}
      style={{ animationDelay: `${OPENING.enter}ms` }}
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen && !sending) tour.send();
      }}
    >
      <div
        className={cn(
          // The guide outlines it already, so leave out its own focus ring.
          "[&>[data-tour=composer]]:border-border! [&>[data-tour=composer]]:ring-0!",
          waiting && "[&_textarea]:cursor-pointer",
        )}
        onClick={waiting ? tour.write : undefined}
        onKeyDown={(event) => {
          const types = event.key.length === 1 || event.key === "Enter";
          if (!waiting || !types || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          tour.write();
        }}
      >
        <ComposerBox value={prompt} readOnly describedBy={asking ? "tour-request" : undefined}>
          {tour.shows("repo") && (
            <div
              data-tour="repo"
              className="flex min-w-0 motion-safe:animate-enter motion-safe:[animation-delay:300ms]"
            >
              <RepoPicker
                open={tour.picking}
                onOpenChange={tour.setPicking}
                disabled={false}
                invalid={false}
                value={chosen ? { slug: PRACTICE_REPO } : null}
                onChange={() => {
                  if (!chosen) tour.next();
                }}
                groups={GROUPS}
                search=""
                onSearch={() => undefined}
                loading={false}
                problem={null}
              />
            </div>
          )}
          {chosen && (
            <div
              data-tour="send"
              className="ml-auto flex motion-safe:animate-enter motion-safe:[animation-delay:300ms]"
            >
              <SendButton busy={sending} disabled={false} />
            </div>
          )}
        </ComposerBox>
      </div>
      {asking && (
        <p id="tour-request" className="sr-only">
          {tour.step?.title}. {tour.step?.body}
        </p>
      )}
    </form>
  );
}

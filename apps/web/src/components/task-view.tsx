import { ArrowDownIcon, ArrowLeftIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { AgentContext, TaskDto } from "@af/core/api-contract";
import { TaskSummary } from "@/components/task-summary";
import { TaskTitle } from "@/components/task-title";
import { RequesterMessage, Timeline } from "@/components/timeline";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { StageTiming, TimelineItem } from "@/lib/activity";
import { cn } from "@/lib/utils";

/** The request as asked: a few lines, the rest a click away. */
function Request({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    const element = paragraph.current;
    if (!element || open) return;

    const measure = () => setClipped(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <div className="grid grid-cols-1 gap-1.5">
      <p ref={paragraph} className={cn("whitespace-pre-wrap", !open && "line-clamp-5")}>
        {text}
      </p>
      {(open || clipped) && (
        <button
          type="button"
          aria-expanded={open}
          className="justify-self-start text-muted-foreground underline underline-offset-4 hover:text-foreground"
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** Keeps the newest of `count` entries in view until the reader scrolls away from it. */
export function useFollowLatest(count: number, live: boolean, waiting: boolean) {
  const pinned = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const jumpToLatest = () => {
    pinned.current = true;
    window.scrollTo({ top: document.documentElement.scrollHeight });
  };

  // Follow the newest event while the reader is at the bottom; leave them alone otherwise.
  useEffect(() => {
    const onScroll = () => {
      pinned.current =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 48;
      setShowLatest(!pinned.current);
    };
    const observer = new ResizeObserver(onScroll);
    observer.observe(document.body);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  const wasLive = useRef(false);
  useLayoutEffect(() => {
    if ((live || wasLive.current) && pinned.current) jumpToLatest();
    wasLive.current = live;
  }, [count, live, waiting]);

  return { showLatest, jumpToLatest };
}

/** A task's page, from what is known about it. The tour shows its practice task here too. */
export function TaskView({
  task,
  step,
  context,
  timing,
  items,
  loading,
  error,
  cancelling,
  onCancel,
  onLatest,
  actions,
  details,
  changes,
  question,
  children,
}: {
  task: TaskDto;
  step: string | undefined;
  context?: AgentContext;
  timing: StageTiming;
  items: TimelineItem[];
  loading: boolean;
  error: string | null;
  cancelling: boolean;
  /** Absent where it cannot be cancelled. */
  onCancel?: (() => void) | undefined;
  /** Scrolls to the newest activity. Absent while it is in view. */
  onLatest?: (() => void) | undefined;
  /** More buttons for the progress bar. */
  actions?: ReactNode;
  /** More about the task, in line under its title. */
  details?: ReactNode;
  /** What came of it, after the last activity. */
  changes?: ReactNode;
  question?: ReactNode;
  /** The bar at the bottom. */
  children: ReactNode;
}) {
  const { mine } = task;
  const live = !cancelling && !error && (task.status === "running" || task.status === "queued");
  const requester = task.requester?.displayName ?? "someone else";
  const author = mine ? "You" : requester;
  return (
    <div
      data-slot="task-page"
      className="mx-auto flex min-h-[calc(100dvh-var(--header-height))] w-full max-w-5xl flex-col px-4 pt-5 wrap-anywhere [--thread-bg:color-mix(in_oklab,var(--muted)_75%,var(--card))] md:px-6 dark:[--thread-bg:var(--background)]"
    >
      <div data-tour="heading" className="mb-2 grid grid-cols-1 gap-2">
        <Button
          asChild
          variant="ghost"
          size="xs"
          className="-ml-2 justify-self-start text-muted-foreground"
        >
          <Link to="/tasks">
            <ArrowLeftIcon data-icon="inline-start" /> Tasks
          </Link>
        </Button>
        <h1
          title={task.title}
          className="min-w-0 text-xl leading-snug font-semibold tracking-tight wrap-anywhere"
        >
          <TaskTitle
            key={task.id}
            title={task.title}
            className="line-clamp-2 sm:truncate sm:block"
          />
        </h1>
      </div>

      <TaskSummary
        task={task}
        step={step}
        context={live ? context : undefined}
        timing={timing}
        loading={loading}
        cancelling={cancelling}
        onCancel={onCancel}
        actions={actions}
      >
        {details}
      </TaskSummary>

      <div
        data-slot="task-history"
        className="grid flex-1 grid-cols-1 content-start gap-3 bg-(--thread-bg) px-4 pt-3 pb-5 max-md:-mx-4 md:border-x md:border-input md:px-5 [&_:is(button,a,textarea)]:scroll-mt-56 [&_:is(button,a,textarea)]:scroll-mb-40"
      >
        <RequesterMessage
          at={task.createdAt}
          requester={
            task.startSource === "automatic"
              ? "MR automation"
              : task.startSource === "mcp"
                ? `${author} via MCP`
                : author
          }
        >
          <Request text={task.prompt} />
        </RequesterMessage>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {loading ? (
          <p role="status" className="text-xs text-muted-foreground">
            Loading activity…
          </p>
        ) : items.length === 0 && !error ? (
          <p className="text-xs text-muted-foreground">No activity yet.</p>
        ) : (
          <Timeline
            items={items}
            live={live && !context?.compacting}
            requester={mine ? undefined : requester}
          />
        )}
        {task.error &&
          !items.some((item) => item.kind === "outcome" && item.text === task.error) && (
            <Alert variant="destructive">
              <AlertDescription className="whitespace-pre-wrap">{task.error}</AlertDescription>
            </Alert>
          )}
        {changes}
        {question}
      </div>

      <div className="sticky bottom-0 z-10 bg-(--thread-bg) px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:-mx-4 md:border-x md:border-input md:px-5">
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-full bg-(--thread-bg) mask-[linear-gradient(transparent,black_100%)] motion-safe:transition-[height]",
            onLatest ? "h-12" : "h-5",
          )}
        />
        {onLatest && (
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="absolute bottom-[calc(100%+0.625rem)] left-1/2 -translate-x-1/2 border-input bg-card shadow-md dark:bg-card dark:hover:bg-muted"
            aria-label="Jump to latest"
            title="Jump to latest"
            onClick={onLatest}
          >
            <ArrowDownIcon />
          </Button>
        )}
        {children}
      </div>
    </div>
  );
}

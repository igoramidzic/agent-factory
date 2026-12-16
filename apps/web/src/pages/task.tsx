import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, LoaderIcon, PlayIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { Page } from "@/components/layout/page";
import { Markdown } from "@/components/markdown";
import { PendingInput } from "@/components/pending-input";
import { TaskSummary } from "@/components/task-summary";
import { TaskContainers } from "@/components/task-containers";
import { RequesterMessage, Timeline } from "@/components/timeline";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useDraft } from "@/hooks/use-draft";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useTask } from "@/hooks/use-tasks";
import { buildTimeline, stageTiming } from "@/lib/activity";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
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

export function TaskPage() {
  const { id = "" } = useParams();
  return <TaskDetail key={id} id={id} />;
}

function TaskDetail({ id }: { id: string }) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const now = useNow();
  const task = useTask(id);
  const feed = useTaskEvents(id);
  const step = useTaskStep(task.data, feed.activity.step);
  const pendingInput = task.data?.pendingInput;
  const waiting = task.data?.status === "awaiting_input";
  const items = useMemo(() => {
    const history = buildTimeline(feed.events);
    // The pending question already has its own reply controls at the end of the thread.
    if (pendingInput && history.at(-1)?.kind === "question") history.pop();
    return history;
  }, [feed.events, pendingInput]);
  const { text: message, setText: setMessage, clear: clearMessage } = useDraft(id);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["tasks"] });
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const pinned = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const jumpToLatest = () => {
    pinned.current = true;
    window.scrollTo({ top: document.documentElement.scrollHeight });
  };
  const send = useMutation({
    mutationFn: (text: string) => client.sendMessage(id, { text }),
    onMutate: () => task.data?.status,
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) await refresh();
    },
    onSuccess: () => {
      clearMessage();
      jumpToLatest();
      return refresh();
    },
  });

  // Follow the newest event while the reader is at the bottom; leave them alone otherwise.
  const live = task.data ? isActive(task.data) : false;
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
  }, [items.length, live, waiting]);

  if (task.error) {
    const missing = task.error instanceof ApiError && task.error.status === 404;
    return (
      <Page className="justify-items-start">
        <Alert variant="destructive">
          <AlertDescription>
            {missing ? "This task doesn't exist." : errorMessage(task.error)}
          </AlertDescription>
        </Alert>
        <Button asChild variant="outline" size="sm">
          <Link to="/tasks">
            <ArrowLeftIcon data-icon="inline-start" /> Tasks
          </Link>
        </Button>
      </Page>
    );
  }
  if (!task.data)
    return (
      <Page>
        <p role="status" className="text-xs text-muted-foreground">
          Loading task…
        </p>
      </Page>
    );

  const data = task.data;
  const timing = stageTiming(data, feed.events, now);
  const { mine } = data;
  const requester = data.requester?.displayName ?? "someone else";

  const cancelling = live && (cancel.isPending || data.cancelling === true);
  const cancelled = data.status === "cancelled";
  const text = message.trim();
  const canSend = !cancelling && !waiting && !send.isPending && (!!text || cancelled);
  let placeholder = live ? "Steer the agents…" : "Ask for a follow-up…";
  if (cancelling) placeholder = "Cancelling task…";
  else if (cancelled) placeholder = "Add instructions before resuming (optional)";
  else if (waiting) placeholder = "Answer the question above first";

  // A send can race a cancellation in another tab. Keep the draft, but retire
  // the conflict once the task has moved on.
  const staleConflict =
    send.error instanceof ApiError && send.error.status === 409 && send.context !== data.status;

  return (
    <div
      data-slot="task-page"
      className="mx-auto flex min-h-[calc(100dvh-var(--header-height))] w-full max-w-5xl flex-col px-4 pt-5 wrap-anywhere [--thread-bg:color-mix(in_oklch,var(--muted)_75%,var(--card))] md:px-6 dark:[--thread-bg:var(--background)]"
    >
      <div className="mb-2 grid grid-cols-1 gap-2">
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
        <h1 className="text-xl leading-snug font-semibold tracking-tight wrap-anywhere">
          {data.title}
        </h1>
      </div>

      <TaskSummary
        task={data}
        now={now}
        step={step}
        timing={timing}
        activity={feed.activity}
        loading={feed.loading}
        cancelling={cancelling}
        onCancel={() => cancel.mutate()}
      >
        <TaskContainers taskId={data.id} now={now}>
          {(list) => (
            <section className="grid grid-cols-1 gap-2 border-t pt-3">
              <h2 className="font-medium text-muted-foreground">Containers</h2>
              {list}
            </section>
          )}
        </TaskContainers>
      </TaskSummary>

      <div className="grid flex-1 grid-cols-1 content-start gap-3 bg-(--thread-bg) px-4 pt-3 pb-5 max-md:-mx-4 md:border-x md:border-input md:px-5 [&_:is(button,a,textarea)]:scroll-mt-56 [&_:is(button,a,textarea)]:scroll-mb-40">
        <RequesterMessage at={data.createdAt} requester={mine ? undefined : requester}>
          <Request text={data.prompt} />
        </RequesterMessage>
        {feed.error && (
          <Alert variant="destructive">
            <AlertDescription>{feed.error}</AlertDescription>
          </Alert>
        )}
        {feed.loading ? (
          <p role="status" className="text-xs text-muted-foreground">
            Loading activity…
          </p>
        ) : items.length === 0 && !feed.error ? (
          <p className="text-xs text-muted-foreground">No activity yet.</p>
        ) : (
          <Timeline items={items} live={live} requester={mine ? undefined : requester} />
        )}
        {data.error &&
          !items.some((item) => item.kind === "outcome" && item.text === data.error) && (
            <Alert variant="destructive">
              <AlertDescription className="whitespace-pre-wrap">{data.error}</AlertDescription>
            </Alert>
          )}
        {pendingInput && !mine && (
          <Card>
            <CardHeader>
              <CardTitle>Waiting for {requester}&apos;s answer</CardTitle>
            </CardHeader>
            <CardContent>
              <Markdown text={pendingInput.question} />
            </CardContent>
          </Card>
        )}
        {pendingInput && mine && (
          <PendingInput key={pendingInput.id} taskId={data.id} input={pendingInput} />
        )}
      </div>

      <div className="sticky bottom-0 z-10 bg-(--thread-bg) px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] max-md:-mx-4 md:border-x md:border-input md:px-5">
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-full bg-(--thread-bg) mask-[linear-gradient(transparent,black_100%)] motion-safe:transition-[height]",
            showLatest ? "h-12" : "h-5",
          )}
        />
        {showLatest && (
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="absolute bottom-[calc(100%+0.625rem)] left-1/2 -translate-x-1/2 border-input bg-card shadow-md dark:bg-card dark:hover:bg-muted"
            aria-label="Jump to latest"
            title="Jump to latest"
            onClick={jumpToLatest}
          >
            <ArrowDownIcon />
          </Button>
        )}
        {mine && !pendingInput && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) send.mutate(text || "Continue where you left off.");
            }}
          >
            <div className="border border-input bg-card text-card-foreground shadow-[0_-4px_20px_rgb(0_0_0/0.07),0_3px_8px_rgb(0_0_0/0.08)] dark:shadow-black/30 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50">
              <Textarea
                aria-label="Message the agents"
                rows={2}
                maxLength={20000}
                className="max-h-[30dvh] min-h-[4.5rem] resize-none [@media(max-height:480px)]:min-h-10 border-0 px-3 py-3 text-sm focus-visible:ring-0 disabled:bg-transparent md:text-sm dark:bg-transparent dark:disabled:bg-transparent"
                readOnly={send.isPending}
                disabled={waiting || cancelling}
                placeholder={placeholder}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  // Empty Enter should never restart a cancelled task.
                  if (!event.repeat && text) event.currentTarget.form?.requestSubmit();
                }}
              />
              <div className="flex justify-end px-2 pb-2">
                <Button
                  type="submit"
                  size={cancelled ? "default" : "icon"}
                  aria-label={cancelled ? undefined : "Send"}
                  title={cancelled ? undefined : "Send"}
                  disabled={!canSend}
                >
                  {send.isPending ? (
                    <LoaderIcon className="animate-spin" />
                  ) : cancelled ? (
                    <PlayIcon data-icon="inline-start" />
                  ) : (
                    <ArrowUpIcon />
                  )}
                  {cancelled && (text ? "Send and resume" : "Resume task")}
                </Button>
              </div>
            </div>
            {send.error && !staleConflict && (
              <p role="alert" className="mt-1.5 text-xs text-negative">
                {errorMessage(send.error)}
              </p>
            )}
          </form>
        )}
        {!mine && (
          <p className="flex-1 py-2 text-xs text-muted-foreground">
            You can follow this task. Only {requester} can steer it.
          </p>
        )}
      </div>
    </div>
  );
}

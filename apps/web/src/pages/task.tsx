import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon, ArrowUpIcon, LoaderIcon, UserIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { Page } from "@/components/layout/page";
import { Markdown } from "@/components/markdown";
import { PendingInput } from "@/components/pending-input";
import { RepositoryLink } from "@/components/repository-link";
import { TaskSummary } from "@/components/task-summary";
import { TaskContainers } from "@/components/task-containers";
import { Timeline } from "@/components/timeline";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useDraft } from "@/hooks/use-draft";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useTask } from "@/hooks/use-tasks";
import { buildTimeline } from "@/lib/activity";
import { errorMessage, taskRepoUrl, taskTarget } from "@/lib/format";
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
    <div className="grid gap-1.5 text-xs">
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
  const navigate = useNavigate();
  const now = useNow();
  const task = useTask(id);
  const feed = useTaskEvents(id);
  const step = useTaskStep(task.data, feed.activity.step);
  const items = useMemo(() => buildTimeline(feed.events), [feed.events]);
  const { text: message, setText: setMessage, clear: clearMessage } = useDraft(id);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["tasks"] });
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: () => client.deleteTask(id),
    onSuccess: async () => {
      clearMessage();
      await navigate("/tasks");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const send = useMutation({
    mutationFn: () => client.sendMessage(id, { text: message.trim() }),
    onSuccess: () => {
      clearMessage();
      return refresh();
    },
  });

  // Follow the newest event while the reader is at the bottom; leave them alone otherwise.
  const end = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      pinned.current = window.innerHeight + window.scrollY >= document.body.scrollHeight - 160;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const live = task.data ? isActive(task.data) : false;
  useEffect(() => {
    if (live && pinned.current) end.current?.scrollIntoView({ block: "end" });
  }, [items.length, live]);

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
  if (!task.data) return null;

  const data = task.data;
  const waiting = data.status === "awaiting_input";
  const cancelling = live && (cancel.isPending || data.cancelling === true);
  const target = taskTarget(data);
  const { mine } = data;
  const requester = data.requester?.displayName ?? "someone else";

  const submit = () => {
    if (!cancelling && message.trim() && !send.isPending) send.mutate();
  };

  return (
    <Page>
      <div className="grid gap-3">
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
        {(target || !mine) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs wrap-anywhere text-muted-foreground">
            {target && <RepositoryLink label={target} url={taskRepoUrl(data)} />}
            {!mine && <span>Asked by {requester}</span>}
          </div>
        )}
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this task?</DialogTitle>
            <DialogDescription>
              This permanently deletes the task and its history. Any published branch or pull
              request stays in the repository.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {data.error && (
        <Alert variant="destructive">
          <AlertDescription className="whitespace-pre-wrap">{data.error}</AlertDescription>
        </Alert>
      )}
      {data.pendingInput && !mine && (
        <Card>
          <CardHeader>
            <CardTitle>Waiting for {requester}&apos;s answer</CardTitle>
          </CardHeader>
          <CardContent>
            <Markdown text={data.pendingInput.question} />
          </CardContent>
        </Card>
      )}
      {data.pendingInput && mine && (
        <PendingInput key={data.pendingInput.id} taskId={data.id} input={data.pendingInput} />
      )}

      <div className="grid grid-cols-1 items-start gap-6 wrap-anywhere lg:grid-cols-[minmax(0,1fr)_20rem]">
        <TaskSummary
          task={data}
          now={now}
          step={step}
          activity={feed.activity}
          loading={feed.loading}
          cancelling={cancelling}
          onCancel={() => cancel.mutate()}
          onDelete={() => setConfirmDelete(true)}
        >
          <TaskContainers taskId={data.id} now={now}>
            {(list) => (
              <CardContent className="grid gap-2 py-4">
                <h2 className="font-medium text-muted-foreground">Containers</h2>
                {list}
              </CardContent>
            )}
          </TaskContainers>
        </TaskSummary>
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-3">
            <CardTitle className="flex items-center gap-2">
              Activity
              {live && (
                <span className="inline-flex items-center gap-1.5 text-xs font-normal text-info">
                  <span className="size-1.5 animate-pulse bg-info" /> Live
                </span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <section className="grid gap-1.5 border-b bg-muted/30 px-4 py-3">
              <h2 className="flex items-center gap-1.5 text-xs font-medium">
                <UserIcon className="size-3.5" /> Request
                {!mine && <span className="text-muted-foreground">from {requester}</span>}
              </h2>
              <Request key={data.id} text={data.prompt} />
            </section>
            {feed.error && (
              <Alert variant="destructive" className="m-4 w-auto">
                <AlertDescription>{feed.error}</AlertDescription>
              </Alert>
            )}
            {feed.loading ? null : items.length === 0 ? (
              <p className="animate-reveal p-4 text-xs text-muted-foreground">Nothing yet.</p>
            ) : (
              <div className="animate-reveal">
                <Timeline items={items} live={live} requester={mine ? undefined : requester} />
              </div>
            )}
            <div ref={end} />
          </CardContent>
          {mine ? (
            <form
              className="border-t p-3"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <div className="flex items-end gap-2 border border-input bg-background p-1.5 focus-within:border-ring dark:bg-input/30">
                <Textarea
                  aria-label="Message the agents"
                  rows={1}
                  className="min-h-8 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
                  readOnly={send.isPending}
                  disabled={waiting || cancelling}
                  placeholder={
                    waiting
                      ? "Answer the question above first"
                      : isActive(data)
                        ? "Steer the agents…"
                        : "Ask for a follow-up…"
                  }
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      if (!event.repeat) submit();
                    }
                  }}
                />
                <Button
                  type="submit"
                  size="icon-sm"
                  aria-label="Send"
                  disabled={waiting || cancelling || send.isPending || !message.trim()}
                >
                  {send.isPending ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
                </Button>
              </div>
              {send.error && (
                <p className="mt-1.5 text-xs text-negative">{errorMessage(send.error)}</p>
              )}
            </form>
          ) : (
            <p className="border-t p-4 text-xs text-muted-foreground">
              You can follow this task. Only {requester} can steer it.
            </p>
          )}
        </Card>
      </div>
    </Page>
  );
}

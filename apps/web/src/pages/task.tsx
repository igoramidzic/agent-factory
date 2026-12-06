import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  LoaderIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { AgentRoster } from "@/components/agents";
import { PendingInput } from "@/components/pending-input";
import { Pipeline } from "@/components/pipeline";
import { StatusBadge } from "@/components/status-badge";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useNow } from "@/hooks/use-now";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useTask } from "@/hooks/use-tasks";
import { buildTimeline } from "@/lib/activity";
import { errorMessage, formatAge, formatDuration, taskElapsedMs, taskTarget } from "@/lib/format";
import { useSession } from "@/lib/session";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </div>
  );
}

export function TaskPage() {
  const { id = "" } = useParams();
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const now = useNow();
  const task = useTask(id);
  const feed = useTaskEvents(id);
  const items = useMemo(() => buildTimeline(feed.events), [feed.events]);
  const [message, setMessage] = useState("");

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["tasks"] });
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: () => client.deleteTask(id),
    onSuccess: async () => {
      await navigate("/tasks");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const send = useMutation({
    mutationFn: () => client.sendMessage(id, { text: message.trim() }),
    onSuccess: () => {
      setMessage("");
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
      <div className="flex flex-col items-start gap-3">
        <Alert variant="destructive">
          <AlertDescription>
            {missing ? "There is no such task among yours." : errorMessage(task.error)}
          </AlertDescription>
        </Alert>
        <Button asChild variant="outline" size="sm">
          <Link to="/tasks">
            <ArrowLeftIcon /> All tasks
          </Link>
        </Button>
      </div>
    );
  }
  if (!task.data) return <Skeleton className="h-96" />;

  const data = task.data;
  const elapsed = taskElapsedMs(data, now);
  const result = data.result;
  const working = data.status === "running";
  const waiting = data.status === "awaiting_input";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <Link
          to="/tasks"
          className="inline-flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" /> All tasks
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg leading-snug font-semibold">{data.title}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <StatusBadge status={data.status} />
              <span>{taskTarget(data) ?? "repository not chosen yet"}</span>
              <span className="font-mono">{data.id}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {result?.kind === "pull_request" && (
              <Button asChild size="sm">
                <a href={result.url} target="_blank" rel="noreferrer">
                  <GitPullRequestIcon /> PR #{result.number} <ExternalLinkIcon />
                </a>
              </Button>
            )}
            {isActive(data) && (
              <Button
                variant="outline"
                size="sm"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                <SquareIcon /> Cancel
              </Button>
            )}
            {!working && (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" size="sm">
                    <Trash2Icon /> Delete
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Delete this task?</DialogTitle>
                    <DialogDescription>
                      The task and its history are removed for good. A pull request or branch it
                      opened stays as it is.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button variant="outline">Keep it</Button>
                    </DialogClose>
                    <Button
                      variant="destructive"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate()}
                    >
                      Delete task
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </div>
      </div>

      <Pipeline task={data} className="max-w-xl" />

      {data.error && (
        <Alert variant="destructive">
          <AlertDescription className="whitespace-pre-wrap">{data.error}</AlertDescription>
        </Alert>
      )}
      {data.pendingInput && (
        <PendingInput key={data.pendingInput.id} taskId={data.id} input={data.pendingInput} />
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              Activity
              {live && (
                <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                  <span className="size-1.5 animate-pulse rounded-full bg-sky-500" /> live
                </span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            {feed.error && (
              <Alert variant="destructive" className="m-4 w-auto">
                <AlertDescription>{feed.error}</AlertDescription>
              </Alert>
            )}
            {feed.loading ? (
              <div className="flex flex-col gap-2 p-4">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-5 w-1/2" />
                <Skeleton className="h-5 w-3/5" />
              </div>
            ) : items.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Nothing has happened yet.</p>
            ) : (
              <Timeline items={items} />
            )}
            <div ref={end} />
          </CardContent>
          <form
            className="flex items-end gap-2 border-t p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (message.trim()) send.mutate();
            }}
          >
            <div className="flex-1">
              <Textarea
                aria-label="Message to the task"
                rows={1}
                className="min-h-9"
                disabled={waiting}
                placeholder={
                  waiting
                    ? "Answer the question above first"
                    : isActive(data)
                      ? "Steer the agent while it works"
                      : "Ask for a follow-up on the same branch"
                }
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && message.trim())
                    send.mutate();
                }}
              />
              {send.error && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {errorMessage(send.error)}
                </p>
              )}
            </div>
            <Button
              type="submit"
              size="icon-lg"
              aria-label="Send"
              disabled={waiting || send.isPending || !message.trim()}
            >
              {send.isPending ? <LoaderIcon className="animate-spin" /> : <SendIcon />}
            </Button>
          </form>
        </Card>

        <div className="flex flex-col gap-4 lg:sticky lg:top-18">
          <Card className="gap-3">
            <CardHeader>
              <CardTitle className="text-sm">Agents</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <AgentRoster activity={feed.activity} working={working} />
            </CardContent>
          </Card>
          <Card className="gap-3">
            <CardHeader>
              <CardTitle className="text-sm">Details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="flex flex-col gap-1.5">
                <Fact label="Created">{formatAge(data.createdAt, now)}</Fact>
                <Fact label="Worked">{elapsed === null ? "-" : formatDuration(elapsed)}</Fact>
                <Fact label="Review rounds">{data.reviewRounds}</Fact>
                <Fact label="Turns">{data.turns}</Fact>
                <Fact label="Tool calls">{feed.activity.toolCalls}</Fact>
                {data.repoSlug && <Fact label="Repository">{data.repoSlug}</Fact>}
                {result?.kind === "pull_request" && <Fact label="Branch">{result.branch}</Fact>}
                {result && result.kind !== "pull_request" && (
                  <Fact label="Result">
                    {result.kind === "patch" ? "Patch only" : "No changes"}
                  </Fact>
                )}
              </dl>
              {result && result.kind !== "pull_request" && (
                <p className="mt-2 text-xs text-muted-foreground">{result.reason}</p>
              )}
            </CardContent>
          </Card>
          <Card className="gap-3">
            <CardHeader>
              <CardTitle className="text-sm">Request</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="max-h-64 overflow-auto text-sm whitespace-pre-wrap">{data.prompt}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

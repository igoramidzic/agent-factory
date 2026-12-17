import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { Page } from "@/components/layout/page";
import { Markdown } from "@/components/markdown";
import { PendingInput } from "@/components/pending-input";
import { TaskContainers } from "@/components/task-containers";
import { TaskView, useFollowLatest } from "@/components/task-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChatComposer } from "@/components/chat-composer";
import { useDraft } from "@/hooks/use-draft";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useTask } from "@/hooks/use-tasks";
import { buildTimeline, stageTiming } from "@/lib/activity";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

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

  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const send = useMutation({
    mutationFn: (text: string) => client.sendMessage(id, { text }),
    onMutate: () => task.data?.status,
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) await task.refetch();
    },
    onSuccess: (task) => {
      clearMessage();
      jumpToLatest();
      applyTaskChange(queryClient, { kind: "upsert", task });
    },
  });

  const live = task.data ? isActive(task.data) : false;
  const { showLatest, jumpToLatest } = useFollowLatest(items.length, live, waiting);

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
    <TaskView
      task={data}
      now={now}
      step={step}
      timing={timing}
      activity={feed.activity}
      items={items}
      loading={feed.loading}
      error={feed.error}
      cancelling={cancelling}
      onCancel={() => cancel.mutate()}
      onLatest={showLatest ? jumpToLatest : undefined}
      details={
        <TaskContainers
          taskId={data.id}
          now={now}
          working={data.status === "queued" || data.status === "running"}
        >
          {(list) => (
            <section className="grid grid-cols-1 gap-2 border-t pt-3">
              <h2 className="font-medium text-muted-foreground">Containers</h2>
              {list}
            </section>
          )}
        </TaskContainers>
      }
      question={
        pendingInput &&
        !mine && (
          <Card>
            <CardHeader>
              <CardTitle>Waiting for {requester}&apos;s answer</CardTitle>
            </CardHeader>
            <CardContent>
              <Markdown text={pendingInput.question} />
            </CardContent>
          </Card>
        )
      }
    >
      {pendingInput && mine && (
        <PendingInput key={pendingInput.id} taskId={data.id} input={pendingInput} />
      )}
      {mine && !pendingInput && (
        <>
          <ChatComposer
            value={message}
            onChange={setMessage}
            label="Message the agents"
            placeholder={placeholder}
            busy={send.isPending}
            disabled={waiting || cancelling}
            resume={cancelled}
            onSend={() => {
              if (canSend) send.mutate(text || "Continue where you left off.");
            }}
          />
          {send.error && !staleConflict && (
            <p role="alert" className="mt-1.5 text-xs text-negative">
              {errorMessage(send.error)}
            </p>
          )}
        </>
      )}
      {!mine && (
        <p className="flex-1 py-2 text-xs text-muted-foreground">
          You can follow this task. Only {requester} can steer it.
        </p>
      )}
    </TaskView>
  );
}

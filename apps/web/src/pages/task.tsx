import {
  implementationPlanSchema,
  type ChatAttachment,
  type ChatTurn,
} from "@af/core/api-contract";
import { ChatRepositories } from "@/components/chat-repositories";
import { ChatTurnControls } from "@/components/chat-turn";
import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { ChangesButton, ChangesPanel, type ChangesTarget } from "@/components/changes-panel";
import { PublicationButton, publishing } from "@/components/publication";
import { EditedFiles } from "@/components/edited-files";
import { Page } from "@/components/layout/page";
import { Markdown } from "@/components/markdown";
import { PendingInput, QuestionForm } from "@/components/pending-input";
import { TaskContainers } from "@/components/task-containers";
import { TaskSplit } from "@/components/task-split";
import { TaskView, useFollowLatest } from "@/components/task-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChatComposer } from "@/components/chat-composer";
import { useChangesPanel, useTaskChanges } from "@/hooks/use-changes";
import { useDraft } from "@/hooks/use-draft";
import { useNow } from "@/hooks/use-now";
import { useTaskStep } from "@/hooks/use-runners";
import { useWorkspaceExtension } from "@/hooks/use-workspace-extension";
import { useTaskEvents } from "@/hooks/use-task-events";
import { isActive, useTask } from "@/hooks/use-tasks";
import { countChanges } from "@/lib/changes";
import { buildTimeline, stageTiming } from "@/lib/activity";
import { errorMessage } from "@/lib/format";
import { markSeen } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

export function TaskPage() {
  const { id = "" } = useParams();
  return <TaskDetail key={id} id={id} />;
}

function TaskDetail({ id }: { id: string }) {
  const { client, user, reviewsAvailable } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const now = useNow();
  const task = useTask(id);
  const feed = useTaskEvents(id);
  const conversation = task.data?.workflow === "conversation";
  // The detail stream can outrun the shared list snapshot, particularly after
  // reconnecting. Reconcile transitions without fetching on output chunks.
  const transition = conversation
    ? feed.events.findLast(
        (e) =>
          [
            "task.completed",
            "task.failed",
            "task.cancelled",
            "task.status",
            "publication",
          ].includes(e.type) ||
          (e.type === "execution" && ["queued", "provisioning"].includes(String(e.payload.phase))),
      )
    : undefined;
  useEffect(() => {
    if (!transition) return;
    const expected =
      transition.type === "task.status"
        ? transition.payload.status
        : transition.type === "execution"
          ? transition.payload.phase === "queued"
            ? "queued"
            : "running"
          : transition.type === "publication"
            ? undefined
            : transition.type.slice(5);
    const cached = queryClient.getQueryData<{ status: string }>(["tasks", "detail", id]);
    if (expected && cached?.status === expected) return;
    const controller = new AbortController();
    void client
      .getTask(id)
      .then((task) => {
        if (!controller.signal.aborted) applyTaskChange(queryClient, { kind: "upsert", task });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [id, transition, queryClient, client]);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const step = useTaskStep(task.data, feed.activity.step);
  const pendingInput = task.data?.pendingInput;
  const waiting = task.data?.status === "awaiting_input";
  const unanswered = task.data?.unansweredQuestions;
  const recovered =
    unanswered && task.data?.mine && task.data.clarificationQuestions?.length
      ? task.data.clarificationQuestions
      : undefined;
  const items = useMemo(() => {
    const history = buildTimeline(feed.events);
    // The pending question already has its own reply controls at the end of the thread.
    if (pendingInput && history.at(-1)?.kind === "question") history.pop();
    const last = history.at(-1);
    if (unanswered && last?.kind === "outcome" && last.outcome === "completed") {
      history[history.length - 1] = {
        kind: "message",
        seq: last.seq,
        at: last.at,
        role: "author",
        text: last.text ?? "",
        ...(!recovered && { unanswered }),
      };
    }
    return history;
  }, [feed.events, pendingInput, unanswered, recovered]);
  const draft = useDraft(id);
  const { text: message, setText: setMessage, clear: clearMessage } = draft;
  const [attachment, setAttachment] = useState<ChatAttachment>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const chat = task.data?.chat;
  const mode = draft.intent ?? chat?.intent ?? "ask";
  const general = chat?.repositories?.length === 0;
  const intent = general || (mode === "edit" && !chat?.execute) ? "ask" : mode;
  const live = task.data ? isActive(task.data) : false;

  useWorkspaceExtension(task.data);
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const send = useMutation({
    mutationFn: (input: string | { text: string; turn: ChatTurn }) => {
      const text = typeof input === "string" ? input : input.text;
      if (!conversation) return client.sendMessage(id, { text });
      const turn =
        typeof input !== "string"
          ? input.turn
          : !chat
            ? undefined
            : live
              ? chat.intent
                ? { intent: chat.intent }
                : undefined
              : { intent, attachment };
      const scopeVersion = chat?.scopeVersion;
      const key = JSON.stringify([text, turn, scopeVersion]);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.sendMessage(id, {
        text,
        ...(turn && { turn }),
        ...(scopeVersion && { scopeVersion }),
        requestId: retry.current.requestId,
      });
    },
    onMutate: () => task.data?.status,
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) await task.refetch();
    },
    onSuccess: (task) => {
      retry.current = null;
      clearMessage();
      setAttachment(undefined);
      jumpToLatest();
      applyTaskChange(queryClient, { kind: "upsert", task });
    },
  });

  // Opening a finished task is looking at its result: it is no longer news on the list.
  const finishedAt = task.data?.mine && !live ? task.data.finishedAt : null;
  useEffect(() => {
    if (finishedAt) markSeen(user.id, [{ id, finishedAt }]);
  }, [user.id, id, finishedAt]);
  const saved = feed.activity.changes;
  const [panel, setPanel] = useChangesPanel(id);
  // Every save says what it holds. Tasks from before that are asked once.
  const unknown = !feed.loading && saved === undefined;
  // Once it stops, the conversation ends with the files it changed.
  const ended = !feed.loading && task.data !== undefined && !live;
  const draftEvent = conversation
    ? feed.events.findLast(
        (e) =>
          e.type === "publication" ||
          (e.type === "draft" &&
            ["saved", "partial", "restored", "discarded", "conflict", "failed"].includes(
              String(e.payload.phase),
            )),
      )
    : undefined;
  const changes = useTaskChanges(
    id,
    conversation
      ? Boolean(draftEvent) || panel !== "closed"
      : panel !== "closed" || unknown || ended,
    saved,
    conversation
      ? ended
        ? Math.max(transition?.seq ?? 0, draftEvent?.seq ?? 0)
        : draftEvent?.seq
      : undefined,
  );
  const publication = changes.data?.draft?.publication;
  const locked =
    publishing(publication) ||
    publication?.phase === "uncertain" ||
    publication?.phase === "missing";
  const counts = saved ?? (changes.data && countChanges(changes.data.files));
  // Without changes there is nothing to offer, whatever was chosen before.
  const changed = Boolean(draftEvent) || (counts !== undefined && counts.files > 0);
  const shown = changed ? panel : "closed";
  const beside = shown !== "closed";
  const { history, showLatest, jumpToLatest } = useFollowLatest(
    feed.loading ? 0 : feed.events.length + 1,
    live,
    waiting,
    user.id + ":" + id,
  );

  const changesButton = useRef<HTMLButtonElement>(null);
  // The conversation gets narrower and so longer. Keep its end in view if it was.
  const atLatest = useRef(true);
  useEffect(() => {
    atLatest.current = !showLatest;
  });
  const edited =
    ended && changed && !(conversation && changes.error) ? changes.data?.files : undefined;
  const listsFiles = edited !== undefined && edited.length > 0;
  const wasLive = useRef(false);
  useLayoutEffect(() => {
    if (live) wasLive.current = true;
    else if (listsFiles && wasLive.current) {
      wasLive.current = false;
      if (atLatest.current) jumpToLatest();
    }
  }, [live, listsFiles, jumpToLatest]);
  const [target, setTarget] = useState<ChangesTarget>();
  const wasBeside = useRef(beside);
  useEffect(() => {
    if (wasBeside.current === beside) return;
    wasBeside.current = beside;
    if (!atLatest.current) return;
    const until = performance.now() + 300;
    let frame = requestAnimationFrame(function follow() {
      jumpToLatest();
      if (performance.now() < until) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [beside, jumpToLatest]);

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
  if (data.reviewOnly)
    return <Navigate replace to={`/reviews/${data.reviewOnly.project}/${data.reviewOnly.iid}`} />;
  const published = changes.data?.draft?.published;
  const reviewUrl =
    reviewsAvailable && published?.base.provider === "gitlab" && published.link?.url;
  const timing = stageTiming(data, feed.events, now);
  const { mine } = data;
  const requester = data.requester?.displayName ?? "someone else";

  const cancelling = cancel.isPending || (live && data.cancelling === true);
  const cancelled = data.status === "cancelled";
  const text = message.trim();
  const canSend = !cancelling && !waiting && !send.isPending && (!!text || cancelled);
  const proposal =
    chat && data.status === "completed" && mine
      ? implementationPlanSchema.safeParse(
          feed.events.findLast((e) => e.type === "task.completed")?.payload.implementationPlan,
        ).data
      : undefined;
  const plan = chat?.repositories && chat.planId !== proposal?.id ? undefined : proposal;
  let placeholder =
    chat && live
      ? "Steer this turn…"
      : chat && intent === "plan"
        ? plan
          ? "Revise this plan…"
          : "What would you like to plan?"
        : chat && intent === "edit"
          ? chat.edit
            ? "Describe an edit or check…"
            : "What should I check?"
          : conversation
            ? "Ask a follow-up…"
            : live
              ? "Steer the agents…"
              : "Ask for a follow-up…";
  if (cancelling) placeholder = "Cancelling task…";
  else if (cancelled) placeholder = "Add instructions before resuming (optional)";
  else if (unanswered) placeholder = "Answer to continue…";
  else if (waiting) placeholder = "Answer the question above first";

  // A send can race a cancellation in another tab. Keep the draft, but retire
  // the conflict once the task has moved on.
  const staleConflict =
    send.error instanceof ApiError && send.error.status === 409 && send.context !== data.status;

  return (
    <TaskSplit
      state={shown}
      panel={
        <ChangesPanel
          changes={changes.error && conversation ? undefined : changes.data}
          busy={live || locked}
          error={changes.error ? errorMessage(changes.error) : undefined}
          target={target}
          full={shown === "full"}
          onFull={(full) => setPanel(full ? "full" : "open")}
          onClose={() => {
            setPanel("closed");
            // Once the conversation can take the focus again.
            requestAnimationFrame(() => changesButton.current?.focus({ preventScroll: true }));
          }}
        />
      }
    >
      <TaskView
        task={data}
        step={step}
        context={feed.activity.context}
        timing={timing}
        items={items}
        loading={feed.loading}
        error={feed.error}
        cancelling={cancelling}
        onCancel={send.isPending ? undefined : () => cancel.mutate()}
        onLatest={showLatest ? jumpToLatest : undefined}
        history={history}
        actions={
          changed && (
            <>
              {conversation && mine && !changes.error && changes.data?.draft && (
                <PublicationButton
                  draft={changes.data.draft}
                  busy={live}
                  hasChanges={!!changes.data.files.length}
                />
              )}
              <ChangesButton
                ref={changesButton}
                open={beside}
                counts={counts}
                onClick={() => setPanel(beside ? "closed" : "open")}
              />
            </>
          )
        }
        details={
          !conversation && (
            <TaskContainers
              taskId={data.id}
              now={now}
              working={data.status === "queued" || data.status === "running"}
            />
          )
        }
        changes={
          <>
            {plan && plan.turn === data.turns && (
              <div className="flex flex-wrap gap-2 py-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={locked || send.isPending}
                  onClick={() => {
                    draft.setIntent("plan");
                    composer.current?.focus();
                  }}
                >
                  Revise plan
                </Button>
                {chat?.edit && !changes.data?.draft?.partial && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!text || !!attachment || locked || send.isPending}
                    onClick={() =>
                      send.mutate({
                        text: "Implement plan " + plan.version + " in my draft.",
                        turn: { intent: "edit", approvedPlanId: plan.id },
                      })
                    }
                  >
                    Implement this plan
                  </Button>
                )}
              </div>
            )}
            {reviewUrl && (
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  void client
                    .openReview(reviewUrl)
                    .then(({ project, iid }) => navigate(`/reviews/${project}/${iid}`))
                    .catch((error) => toast.error(errorMessage(error)))
                }
              >
                Review published MR
              </Button>
            )}
            {conversation && changed && (
              <button
                type="button"
                onClick={() => setPanel("open")}
                className="mb-2 text-xs font-medium text-muted-foreground underline-offset-4 hover:underline"
              >
                {changes.error
                  ? "Draft unavailable"
                  : changes.data?.draft?.partial
                    ? "Interrupted · Review partial work"
                    : changes.data?.draft?.current
                      ? changes.data.files.length
                        ? "Draft · " + changes.data.draft.current.id.slice(0, 8)
                        : "No unpublished changes"
                      : draftEvent?.payload.phase === "conflict"
                        ? "Branch changed"
                        : "View changes"}
              </button>
            )}
            {listsFiles && (
              <EditedFiles
                files={edited}
                onOpen={(path) => {
                  if (path) setTarget({ path });
                  setPanel("open");
                }}
              />
            )}
          </>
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
          <PendingInput
            key={pendingInput.id}
            taskId={data.id}
            input={pendingInput}
            cancelling={cancelling}
            questions={data.clarificationQuestions}
          />
        )}
        {mine && !pendingInput && (
          <>
            {recovered ? (
              <QuestionForm
                questions={recovered}
                busy={send.isPending || cancelling}
                onSubmit={(answers) => {
                  send.mutate(
                    answers.map((a, i) => `${recovered[i]!.question}\n${a.text}`).join("\n\n"),
                  );
                }}
              />
            ) : (
              <ChatComposer
                inputRef={composer}
                value={message}
                onChange={setMessage}
                label="Message the agents"
                placeholder={placeholder}
                busy={send.isPending}
                disabled={waiting || cancelling || locked}
                resume={cancelled}
                onStop={live ? () => cancel.mutate() : undefined}
                onSend={() => {
                  if (canSend) send.mutate(text || "Continue where you left off.");
                }}
              >
                {chat && (
                  <>
                    {(chat.ref || chat.repositories) && (
                      <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 pt-2 text-xs text-muted-foreground">
                        {chat.repositories && chat.scopeVersion !== undefined && (
                          <ChatRepositories
                            id={id}
                            repositories={chat.repositories}
                            version={chat.scopeVersion}
                            disabled={live || locked || send.isPending}
                          />
                        )}
                        {chat.ref && <span className="truncate">Branch · {chat.ref}</span>}
                      </div>
                    )}
                    {live ? (
                      <p className="px-2 pt-2 text-xs text-muted-foreground">
                        {chat.intent === "plan"
                          ? "Planning"
                          : chat.intent === "ask"
                            ? "Answering"
                            : chat.intent === "edit" && chat.edit
                              ? "Editing"
                              : "Working"}{" "}
                        · Send guidance or stop this turn.
                      </p>
                    ) : (
                      <ChatTurnControls
                        general={general}
                        value={intent}
                        onChange={draft.setIntent}
                        execute={chat.execute}
                        edit={chat.edit}
                        images={chat.images}
                        attachment={attachment}
                        onAttach={setAttachment}
                        disabled={locked || send.isPending}
                      />
                    )}
                  </>
                )}
              </ChatComposer>
            )}
            {send.error && !staleConflict && (
              <p role="alert" className="mt-1.5 text-xs text-negative">
                {errorMessage(send.error)}
              </p>
            )}
          </>
        )}
      </TaskView>
    </TaskSplit>
  );
}

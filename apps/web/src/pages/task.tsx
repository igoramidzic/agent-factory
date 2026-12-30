import { ApiError } from "@af/client/browser";
import type { Draft } from "@af/core/api-contract";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { ChangesSection } from "@/components/changes-section";
import { ChatBranches } from "@/components/branch-picker";
import { useChatActions } from "@/components/chat-actions";
import { ArrivingChatBox, ChatBox, useChatBox } from "@/components/chat-box";
import { ChatFilesChanged, ChatOutcome } from "@/components/chat-outcome";
import { ChatPanel, useChatPanel } from "@/components/chat-panel";
import { ChatPlace, useProjectEditor } from "@/components/chat-place";
import { Page } from "@/components/layout/page";
import { TaskSplit } from "@/components/task-split";
import { TaskLoading, TaskView } from "@/components/task-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useChatChanges } from "@/hooks/use-changes";
import { useCheckIn } from "@/hooks/use-check-in";
import { useFadeOut } from "@/hooks/use-fade-out";
import { useFollowLatest, useKeepEnd } from "@/hooks/use-follow-latest";
import { useFoundMessage } from "@/hooks/use-found-message";
import { useRename } from "@/hooks/use-rename";
import { publicationRequest } from "@/hooks/use-send-message";
import { useTaskEvents, useTaskTransition } from "@/hooks/use-task-events";
import { useListedTask, useTask } from "@/hooks/use-tasks";
import { buildTimeline, messageFiles } from "@/lib/timeline";
import { errorMessage } from "@/lib/format";
import { chatOffers } from "@/lib/offers";
import { markSeenInFront } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";

export function TaskPage() {
  const { id = "" } = useParams();
  const { root, layer, leaving, onLeave } = useFadeOut(id);
  return (
    <div ref={root} className="relative h-full min-h-0">
      <TaskDetail key={id} id={id} leaving={leaving} onLeave={onLeave} />
      <div ref={layer} aria-hidden="true" inert className="pointer-events-none" />
    </div>
  );
}

function TaskDetail({
  id,
  leaving,
  onLeave,
}: {
  id: string;
  /** The chat before it is still fading out. */
  leaving: boolean;
  onLeave: () => void;
}) {
  // Runs while the chat is still on the page: React takes it off after this.
  useLayoutEffect(() => onLeave, [onLeave]);
  const { user } = useSession();
  const { data: task, error } = useTask(id);
  const listed = useListedTask(id);
  const project = useProjectEditor(task ?? listed);
  const feed = useTaskEvents(id);
  const items = useMemo(() => buildTimeline(feed.events), [feed.events]);
  const transition = useTaskTransition(id, task, feed.events);
  const { queuedMessages: queued, context } = feed.activity;
  const live = !!task && isActive(task);

  const box = useChatBox({ id, task, queued, onSent: () => follow.jumpToLatest() });
  const panel = useChatPanel({ id, task, feed, items, forward: box.forward });
  const work = useChatChanges({
    id,
    task,
    events: feed.events,
    loading: feed.loading,
    transition,
    viewing: panel.viewing,
    chosen: panel.repository,
  });
  const checkIn = useCheckIn({
    id,
    task,
    items,
    occupied:
      feed.loading ||
      queued.length > 0 ||
      box.send.isPending ||
      !!box.draft.text ||
      box.attachments.entries.length > 0,
  });
  const actions = useChatActions(id, task, box, panel);
  const rename = useRename(id, task?.title ?? "");

  // It opens in one go: with the files it changed, not before them.
  const [opened, setOpened] = useState(false);
  const loading = !opened && (leaving || feed.loading || work.opening);
  if (!opened && !loading && task) setOpened(true);
  const follow = useFollowLatest(
    loading ? 0 : feed.events.length + 1,
    // The receipt and check results may arrive after the last streamed event.
    live || work.publishing || (transition?.type === "publication" && !work.publication),
    user.id + ":" + id,
  );
  useFoundMessage(id, !loading, follow);
  useKeepEnd(follow, { live, listsFiles: work.edited.length > 0, beside: panel.beside });
  // Opening a finished task is looking at its result: it is no longer news on the list.
  const finishedAt = task && !live ? task.finishedAt : null;
  useEffect(() => {
    if (!finishedAt) return;
    return markSeenInFront(user.id, { id, finishedAt });
  }, [user.id, id, finishedAt]);

  if (error) return <TaskProblem error={error} />;
  // An archived chat is out of the way: archiving it, here or anywhere else, leaves its page.
  if (task?.archivedAt) return <Navigate replace to="/" />;
  if (task?.reviewOnly)
    return <Navigate replace to={`/reviews/${task.reviewOnly.project}/${task.reviewOnly.iid}`} />;

  const page = (chat: ReactNode) => (
    <TaskSplit
      still={panel.still}
      state={panel.state}
      panel={
        <ChatPanel
          panel={panel}
          work={work}
          busy={box.cancelling || work.locked || box.send.isPending || box.attach.isPending}
        />
      }
    >
      {chat}
      {/* Not in the shared box: what is submitted or pasted here would reach its form. */}
      {project.dialog}
    </TaskSplit>
  );
  // While the chat arrives, its panel and the shared box already stand where they will be.
  if (!task)
    return page(
      <TaskLoading id={id} panelOpen={panel.beside}>
        <ArrivingChatBox
          box={box}
          live={!!listed && isActive(listed)}
          place={listed && <ChatPlace task={listed} project={project.name} />}
        />
      </TaskLoading>,
    );

  const offers = chatOffers({
    task,
    events: feed.events,
    transition,
    drafts: work.drafts.map(({ draft }) => draft),
    queued: queued.length > 0,
  });
  const publish = (draft: Draft, text: string, revision: string) =>
    box.send.mutate(publicationRequest(draft, text, revision));
  return page(
    <TaskView
      {...panel.links}
      task={task}
      openingFiles={messageFiles(feed.events.find((event) => event.type === "task.created"))}
      context={context}
      items={items}
      loading={loading}
      error={feed.error}
      cancelling={box.cancelling}
      onLatest={follow.showLatest ? follow.jumpToLatest : undefined}
      history={follow.history}
      onPreviewReady={follow.followIfPinned}
      panel={panel.toggle}
      rename={rename}
      menu={actions.menu}
      actions={actions.buttons}
      details={
        (work.changed || work.requests.length > 0) && (
          <ChangesSection
            work={work}
            offer={offers.publication}
            busy={box.busy}
            onOpen={panel.openChanges}
            onPublish={publish}
            repoUrl={task.repoUrl}
            onRequest={panel.links.onRequest}
          />
        )
      }
      files={
        work.edited.length
          ? {
              at: work.editedAt ?? "end",
              list: (arriving) => (
                <ChatFilesChanged work={work} arriving={arriving} onOpen={panel.openChanges} />
              ),
            }
          : undefined
      }
      changes={
        <ChatOutcome
          task={task}
          transition={transition}
          work={work}
          offers={offers}
          box={box}
          leaving={actions.archiving}
          onPublish={publish}
        />
      }
    >
      <ChatBox
        box={box}
        task={task}
        context={context}
        loading={loading}
        work={work}
        offers={offers}
        checkIn={checkIn}
        commands={actions.commands}
        setup={panel.setup}
        plan={panel.waitingPlan}
        onPlan={panel.openPlan}
        place={
          <>
            <ChatPlace
              task={task}
              project={project.name}
              onEdit={project.edit}
              trigger={project.trigger}
            />
            <ChatBranches
              task={task}
              switching={box.branch}
              busy={box.send.isPending || box.attach.isPending || work.locked}
            />
          </>
        }
      />
    </TaskView>,
  );
}

function TaskProblem({ error }: { error: Error }) {
  const missing = error instanceof ApiError && error.status === 404;
  return (
    <Page className="justify-items-start">
      <Alert variant="destructive">
        <AlertDescription>
          {missing ? "This task doesn't exist." : errorMessage(error)}
        </AlertDescription>
      </Alert>
      <Button asChild variant="outline" size="sm">
        <Link to="/">
          <ArrowLeftIcon data-icon="inline-start" /> Tasks
        </Link>
      </Button>
    </Page>
  );
}

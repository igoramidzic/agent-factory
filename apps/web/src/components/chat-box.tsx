import {
  planReplies,
  planRequest,
  type AgentContext,
  type QueuedMessageAction,
  type TaskDetailDto,
} from "@af/core/api-contract";
import { ApiError } from "@af/client/browser";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SquareIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, NavigationType, useLocation, useNavigationType } from "react-router";
import { notice } from "@/lib/notice";
import { ChatLink } from "@/components/agents";
import type { ChatPanelState } from "@/components/chat-panel";
import { useAttachRepository } from "@/components/chat-repository-action";
import { ServiceCommandWarning } from "@/components/composer-action";
import { Composer, ComposerFooter, useComposerDocked } from "@/components/composer-dock";
import { SessionCheckIn, ShareFeedback } from "@/components/feedback";
import { MessageQueue, QueueEditor, type QueueEntry } from "@/components/message-queue";
import { ModelChange } from "@/components/model-change";
import { ModelPicker, useModelCommand } from "@/components/model-picker";
import { suggestionKeys } from "@/components/next-step";
import { PlanApproval, PlanMode } from "@/components/plan";
import { ProjectSetupActions } from "@/components/project-setup";
import { Button } from "@/components/ui/button";
import type { ChatChanges } from "@/hooks/use-changes";
import type { CheckIn } from "@/hooks/use-check-in";
import { useSwitchBranch } from "@/hooks/use-branches";
import { useChatFiles } from "@/hooks/use-chat-files";
import { useDraft } from "@/hooks/use-draft";
import { useForwardMessage, useSendMessage } from "@/hooks/use-send-message";
import type { Activity } from "@/lib/activity";
import { track } from "@/lib/analytics";
import type { SlashCommand } from "@/lib/commands";
import { useDismissal } from "@/lib/dismissed";
import { errorMessage } from "@/lib/format";
import { chatChoice } from "@/lib/models";
import type { ChatOffers } from "@/lib/offers";
import { planChoice } from "@/lib/plans";
import { useSession } from "@/lib/session";
import { isActive } from "@/lib/task-list";
import { applyTaskChange } from "@/lib/task-updates";

export type ChatBoxState = ReturnType<typeof useChatBox>;

/** What is about to be said to a chat, by which model and with which files, and saying it. */
export function useChatBox({
  id,
  task,
  queued,
  onSent,
}: {
  id: string;
  task: TaskDetailDto | undefined;
  /** The messages waiting for the agent's next turn. */
  queued: Activity["queuedMessages"];
  /** The agent was given something, which the end of the chat will show. */
  onSent: () => void;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const draft = useDraft(id);
  const picker = useModelCommand();
  const attach = useAttachRepository(id);
  const branch = useSwitchBranch(task);
  const chat = task?.chat;
  const live = !!task && isActive(task);
  const selection = chat?.models && task && chatChoice(chat.models, task, queued, draft);
  // Where the agent changes things for the person, it can also plan them first.
  const plans =
    task?.workflow === "conversation" && !task.setupEnvironment && !task.agent && !task.historyOnly;
  const mode = plans && chat ? planChoice(chat, queued, draft) : undefined;
  const model = selection?.changes?.model;
  const attachments = useChatFiles(
    model ? !!chat?.imageModels?.includes(model) : !!chat?.images,
    live ? "Wait for the current reply to finish before sending files." : undefined,
  );
  /** Stop was pressed while a message was still on its way, and follows once it is there. */
  const [stopAsked, setStopAsked] = useState(false);
  const send = useSendMessage({
    id,
    settings: selection?.changes,
    planning: mode?.change,
    attachments,
    queued: queued.length > 0,
    onSent: ({ queue, suggested }) => {
      attach.reset();
      branch.reset();
      if (!queue && !suggested) attachments.clear();
      if (!suggested) draft.clear();
      if (!queue) onSent();
    },
    onSettled: (sent) => {
      setStopAsked(false);
      if (stopAsked && (sent || live)) cancel.mutate();
    },
  });
  const cancel = useMutation({
    mutationFn: () => client.cancel(id),
    onSuccess: (task) => applyTaskChange(cache, { kind: "upsert", task }),
    onError: (error) => notice.failure(error),
  });
  const actOnQueue = useMutation({
    mutationFn: (input: QueuedMessageAction) => client.actOnQueuedMessage(id, input),
    onError: (error) => notice.failure(error),
    onSuccess: (_, input) => {
      if (input.action === "steer") onSent();
    },
  });
  return {
    draft,
    picker,
    selection,
    /** Whether the next message is one for plan mode. Absent where a chat has no such mode. */
    plan: mode && {
      planning: mode.planning,
      on: mode.on,
      set: (on: boolean) => {
        draft.setPlanning(on === mode.kept ? undefined : on);
        send.reset();
      },
    },
    attachments,
    /** Gives the chat a repository to work in. */
    attach,
    /** Moves one of its repositories to another branch. */
    branch,
    send,
    /** Passes on what a side chat asks. */
    forward: useForwardMessage(id, onSent),
    queued,
    actOnQueue,
    cancel,
    cancelling: cancel.isPending || (live && task.cancelling === true),
    stopAsked,
    /** Stops the turn at work, or the one that the message on its way will start. */
    stop: () => (send.isPending ? setStopAsked(true) : cancel.mutate()),
    /** A button cannot say something for the user now. */
    busy: live || send.isPending || !!selection?.unavailable,
  };
}

/** The shared box, which stays on screen while a chat arrives. It takes no message yet. */
export function ArrivingChatBox({
  box,
  live,
  place,
}: {
  box: ChatBoxState;
  /** The agent is at work in the chat. */
  live: boolean;
  place: ReactNode;
}) {
  const { text, setText } = box.draft;
  if (!useComposerDocked()) return null;
  return (
    <Composer
      slim
      name="Send a message"
      label="Message the agents"
      placeholder="Send a message…"
      value={text}
      onChange={setText}
      // Read-only, not disabled: it would dim for the moment the chat takes to arrive.
      readOnly
      held
      place={place}
      onSend={() => undefined}
      // As it will rest once the chat is here. Held, it can't be pressed yet.
      action={{
        text: text.trim(),
        busy: false,
        disabled: false,
        resume: false,
        canSend: !!text.trim(),
        onStop: live ? () => undefined : undefined,
      }}
    />
  );
}

/** Where a chat is written to, or why it can't be. */
export function ChatBox({
  box,
  task,
  context,
  loading,
  work,
  offers,
  checkIn,
  commands,
  setup,
  plan,
  onPlan,
  place,
}: {
  box: ChatBoxState;
  task: TaskDetailDto;
  context: AgentContext | undefined;
  /** The chat's history is still on its way. */
  loading: boolean;
  work: ChatChanges;
  offers: ChatOffers;
  /** Asks how the chat is going, when it is time to. */
  checkIn?: CheckIn | undefined;
  commands: SlashCommand[];
  setup: ChatPanelState["setup"];
  /** The plan that waits for a decision. */
  plan?: ChatPanelState["waitingPlan"];
  /** Shows it beside the chat. */
  onPlan?: () => void;
  /** Where the chat works. */
  place: ReactNode;
}) {
  const location = useLocation();
  const navigation = useNavigationType();
  const [editing, setEditing] = useState<QueueEntry>();
  const { prompt } = offers;
  const [promptDismissed, dismissPrompt] = useDismissal(task.id, "message", offers.answer);
  const { draft, selection, attachments, attach, branch, send, queued, cancelling } = box;
  const { chat, setupEnvironment: isSetup } = task;
  const live = isActive(task);

  // It takes word only from the chat that started it.
  if (task.agent)
    return (
      <Notice text="Sub-agents take messages only from the chat that started them.">
        <ChatLink id={task.agent.parentId} className={noticeLink}>
          Open the main chat
        </ChatLink>
        {live && (
          <Button
            className="ml-auto"
            size="sm"
            variant="outline"
            disabled={cancelling}
            onClick={() => box.cancel.mutate()}
          >
            <SquareIcon data-icon="inline-start" /> Stop sub-agent
          </Button>
        )}
      </Notice>
    );
  if (task.historyOnly)
    return (
      <Notice text="This task is read-only.">
        <Link className={noticeLink} to="/">
          Start a new chat
        </Link>
      </Notice>
    );

  const plugins = task.workflow === "conversation" && !isSetup;
  const files = {
    repositories:
      chat?.repositories ?? (task.tla && task.repo ? [{ tla: task.tla, repo: task.repo }] : []),
    task: {
      taskId: task.id,
      version: chat?.scopeVersion ?? 0,
      revision: work.saved?.seq ?? task.turns,
    },
  };
  if (editing)
    return (
      <QueueEditor
        message={editing}
        files={files}
        plugins={plugins}
        messages={queued}
        busy={box.actOnQueue.isPending}
        onCancel={() => setEditing(undefined)}
        onAction={(input) =>
          box.actOnQueue.mutate(input, { onSuccess: () => setEditing(undefined) })
        }
      />
    );

  const { locked, publishing } = work;
  const cancelled = task.status === "cancelled";
  // `/plan` stays in the message. Alone it has nothing to say, and only turns the mode on.
  const text = draft.text.trim();
  const onlyPlan = !!box.plan && planRequest(text) === "";
  const hasFiles = attachments.entries.length > 0;
  const canSend =
    !attach.isPending &&
    !branch.isPending &&
    !cancelling &&
    !send.isPending &&
    !attachments.blocked &&
    !selection?.unavailable &&
    (!!text || hasFiles || cancelled);
  const queue =
    live && !cancelling && !locked && !hasFiles
      ? () => {
          if (canSend && text && !onlyPlan) send.mutate({ text, queue: true });
        }
      : undefined;
  const say = () => {
    if (onlyPlan && !hasFiles) {
      box.plan?.set(true);
      draft.setText("");
    } else if (canSend)
      send.mutate({ text: text || (hasFiles ? "" : "Continue where you left off.") });
  };
  const suggests = prompt && !promptDismissed && !selection?.unavailable;
  const placeholder = () => {
    if (isSetup) return "Describe what your setup needs…";
    if (cancelling) return "Cancelling task…";
    if (cancelled) return "Add instructions before resuming (optional)";
    if (box.plan?.planning && !live) return "Describe what to plan…";
    return queue ? suggestionKeys() + " to queue" : "Send a message…";
  };
  // A send can race a cancellation in another tab. Keep the draft, but retire
  // the conflict once the task has moved on.
  const staleConflict =
    send.error instanceof ApiError && send.error.status === 409 && send.context !== task.status;
  const errors = [attach.error, branch.error, staleConflict ? null : send.error];
  const settings = (
    <>
      {chat?.models && selection && (
        <ModelPicker
          control={box.picker.control}
          models={chat.models}
          value={selection.choice}
          disabled={send.isPending}
          onChange={(choice) => {
            draft.setModel(choice);
            send.reset();
          }}
        />
      )}
      {box.plan?.on && (
        <PlanMode
          disabled={send.isPending}
          onOff={() => {
            // Typed in front of a message, it would turn the mode on again.
            const asked = planRequest(draft.text);
            if (asked !== undefined) draft.setText(asked);
            box.plan?.set(false);
          }}
        />
      )}
    </>
  );
  // Plan mode can be turned off instead of deciding, which brings the box back.
  const decides = plan && box.plan?.planning && !live;
  const reply = send.isPending ? send.variables : undefined;
  const answering = () => {
    if (!reply) return undefined;
    if (reply.approvesPlan) return "accept";
    return reply.suggested ? "reject" : "revise";
  };
  return (
    <>
      {selection?.unavailable ? (
        <p role="alert" className="mb-2 text-xs text-negative">
          This model is unavailable. Choose another model to continue.
        </p>
      ) : (
        selection &&
        task.model &&
        selection.choice.model !== task.model && (
          <div role="status">
            <ModelChange from={task.model} to={selection.choice.model} pending />
          </div>
        )
      )}
      {chat?.unisolatedCommands && (
        <div className="mb-2">
          <ServiceCommandWarning />
        </div>
      )}
      {isSetup && <ProjectSetupActions save={setup.save} open={setup.open} onEdit={setup.toggle} />}
      {decides ? (
        <>
          <PlanApproval
            key={plan.seq}
            plan={plan}
            sending={answering()}
            busy={box.busy || cancelling || locked}
            onOpen={onPlan}
            onAccept={() =>
              send.mutate({
                text: planReplies.approve,
                suggested: true,
                approvesPlan: plan.seq,
              })
            }
            onReject={() =>
              send.mutate(
                { text: planReplies.reject, suggested: true },
                { onSuccess: () => track("Plan Rejected", { chat_id: task.id }) },
              )
            }
            canRevise={canSend && (!!text || hasFiles)}
            revision={{
              value: draft.text,
              onChange: draft.setText,
              onSend: say,
              files,
              plugins,
              attachments: chat ? attachments : undefined,
              dictated: true,
            }}
          />
          <ComposerFooter place={place} settings={settings} context={context} />
        </>
      ) : (
        <Composer
          slim
          name="Send a message"
          label="Message the agents"
          suggestion={suggests ? { text: prompt, dismiss: dismissPrompt } : undefined}
          placeholder={placeholder()}
          // The suggestion comes with the history, a moment after the chat.
          settling={loading}
          context={context}
          value={draft.text}
          onChange={draft.setText}
          commands={commands}
          plugins={plugins}
          files={files}
          attachments={plugins && chat ? attachments : undefined}
          setup={
            queued.length > 0 ? (
              <MessageQueue
                messages={queued.map(({ seq, text, planning }) => ({
                  seq,
                  text,
                  waits: planning !== undefined && planning !== !!chat?.planning,
                }))}
                onAction={box.actOnQueue.mutate}
                onEdit={setEditing}
                busy={box.actOnQueue.isPending || cancelling || locked || send.isPending}
              />
            ) : (
              checkIn && <SessionCheckIn checkIn={checkIn} />
            )
          }
          focusKey={
            navigation === NavigationType.Push && location.state === "focus-composer"
              ? location.key
              : undefined
          }
          onQueue={queue}
          readOnly={send.isPending}
          disabled={cancelling || locked || setup.save.isPending}
          onSend={say}
          action={{
            text: publishing ? "" : text,
            busy: send.isPending,
            disabled: cancelling || (locked && !publishing) || setup.save.isPending,
            resume: cancelled && !publishing,
            canSend: canSend && !locked,
            onStop: live || publishing || send.isPending ? box.stop : undefined,
            stopping: box.stopAsked || cancelling,
          }}
          place={place}
          settings={settings}
        />
      )}
      {/* Outside the message box, whose form would take what is submitted here. */}
      {checkIn?.telling && checkIn.rating && (
        <ShareFeedback
          chat={task.id}
          seq={null}
          rating={checkIn.rating}
          onClose={checkIn.dismiss}
        />
      )}
      {errors.map(
        (error, i) =>
          error && (
            <p key={i} role="alert" className="mt-1.5 text-xs text-negative">
              {errorMessage(error)}
            </p>
          ),
      )}
    </>
  );
}

const noticeLink = "underline underline-offset-4 hover:text-foreground";

/** Stands where the box would be. */
function Notice({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span>{text}</span>
      {children}
    </div>
  );
}

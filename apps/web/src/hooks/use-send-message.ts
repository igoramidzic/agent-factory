import { ApiError } from "@af/client/browser";
import type { Draft, MessageTurn, TaskDetailDto } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { ChatFiles } from "@/hooks/use-chat-files";
import { isActive, useTask } from "@/hooks/use-tasks";
import type { chatChoice } from "@/lib/models";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

export interface Outgoing {
  text: string;
  turn?: MessageTurn;
  /** Waits for the next turn instead of steering the one in progress. */
  queue?: boolean;
  /** A button said it. What is being typed is something else, and stays. */
  suggested?: boolean;
  /** It says an earlier request again, so a repository may be chosen by its words. */
  restates?: boolean;
  /** Goes ahead with a plan: the event that holds it. */
  approvesPlan?: number;
}

/** Asks for the draft to be published, exactly as it is saved now. */
export const publicationRequest = (
  { published, base }: Draft,
  text: string,
  publicationRevision: string,
): Outgoing => ({
  text,
  suggested: true,
  turn: {
    intent: "edit",
    publicationRevision,
    ...(!published && base.provider !== "git" && { createRequest: true as const }),
  },
});

/** What the next message lets the agent do. Steering keeps the active turn's permissions. */
function messageIntent(task: TaskDetailDto | undefined): MessageTurn["intent"] | undefined {
  const chat = task?.chat;
  if (!chat || isActive(task)) return chat?.intent;
  // The others may be writable where the working repository is not.
  const several = !task.setupEnvironment && (chat.repositories?.length ?? 0) > 1;
  return chat.execute || chat.edit || several ? "edit" : "ask";
}

/** Sends a message to a chat. Trying the same one again never says it twice. */
export function useSendMessage({
  id,
  settings,
  planning,
  attachments,
  queued,
  onSent,
  onSettled,
}: {
  id: string;
  /** The model and effort chosen in the box, where they differ from the chat's. */
  settings: NonNullable<ReturnType<typeof chatChoice>>["changes"];
  /** Switches plan mode with what is typed. */
  planning: boolean | undefined;
  attachments: ChatFiles;
  /** Another message already waits. */
  queued: boolean;
  onSent: (message: Outgoing) => void;
  /** It arrived, or it did not. */
  onSettled: (sent: boolean) => void;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { data: task, refetch } = useTask(id);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ text, turn, queue, suggested, restates, approvesPlan }: Outgoing) => {
      const chat = task?.chat;
      // The service checks the request before any edits on an execution-enabled follow-up.
      const intent = messageIntent(task);
      const mode = turn ?? (intent && { intent });
      const switches = suggested ? undefined : planning;
      if ((settings || switches !== undefined) && !mode)
        throw new Error("Wait for this reply to finish before sending with new settings.");
      const typed = !queue && !suggested;
      const attachment = typed && (await attachments.waitForUploads());
      const autoSelect =
        (typed || restates) &&
        !attachment &&
        !queued &&
        mode?.intent === "ask" &&
        task?.status === "completed" &&
        !task.repo &&
        !task.setupEnvironment &&
        chat?.autoSelectAvailable &&
        chat.repositories?.length === 0;
      const request = {
        text,
        ...(queue && { queue: true }),
        ...(mode && {
          turn: {
            ...mode,
            ...settings,
            ...(switches !== undefined && { planning: switches }),
            ...(approvesPlan && { approvesPlan }),
            ...(attachment && { attachment }),
            ...(autoSelect && { autoSelect: true as const }),
          },
        }),
        ...(chat?.scopeVersion && { scopeVersion: chat.scopeVersion }),
      };
      const key = JSON.stringify(request);
      if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
      return client.sendMessage(id, { ...request, requestId: retry.current.requestId });
    },
    onMutate: () => task?.status,
    onError: async (error) => {
      if (error instanceof ApiError && (error.status === 409 || (settings && error.status === 400)))
        await refetch();
    },
    onSuccess: (updated, message) => {
      retry.current = null;
      onSent(message);
      applyTaskChange(cache, { kind: "upsert", task: updated });
    },
    onSettled: (updated) => onSettled(!!updated),
  });
}

/** Passes on what a side chat asks of the main one. The box keeps its own text and settings. */
export function useForwardMessage(id: string, onSent: () => void) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { data: task } = useTask(id);
  return async (sideChatId: string, requestId: string, text: string) => {
    const intent = messageIntent(task);
    const scopeVersion = task?.chat?.scopeVersion;
    const updated = await client.sendMessage(id, {
      text,
      requestId,
      sideChatId,
      ...(intent && { turn: { intent } }),
      ...(scopeVersion && { scopeVersion }),
    });
    applyTaskChange(cache, { kind: "upsert", task: updated });
    onSent();
  };
}

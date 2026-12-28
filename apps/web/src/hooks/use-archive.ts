import type { TaskDetailDto } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { CHAT_SEARCH, type FoundChat } from "@/hooks/use-tasks";
import { foundState } from "@/hooks/use-found-message";
import { chatPath } from "@/lib/agents";
import { notice } from "@/lib/notice";
import { useSession } from "@/lib/session";
import { applyTaskChange, LIST } from "@/lib/task-updates";
import { undoToast } from "@/lib/undo-toast";

function useArchived() {
  const queryClient = useQueryClient();
  return (task: TaskDetailDto) => {
    applyTaskChange(queryClient, { kind: "upsert", task });
    // It left the lists, or came back: read them again where they are shown.
    void queryClient.invalidateQueries({ queryKey: LIST });
    void queryClient.invalidateQueries({ queryKey: CHAT_SEARCH });
  };
}

/** Opens a chat that a search found, at the message if that has the words. */
export function useOpenFound() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useArchived();
  const open = ({ chat, match }: FoundChat) =>
    void navigate(chatPath(chat), {
      ...(match && { state: foundState({ chatId: chat.id, seq: match.seq, text: match.text }) }),
    });
  const restore = useMutation({
    mutationFn: ({ chat }: FoundChat) => client.setArchived(chat.id, false),
    // Here rather than where it is called, which is gone by then.
    onSuccess: (task, found) => {
      update(task);
      // The chat a sub-agent is read beside came back with it.
      if (task.agent)
        queryClient.removeQueries({
          queryKey: ["tasks", "detail", task.agent.parentId],
          type: "inactive",
        });
      open(found);
    },
    onError: (error) => notice.failure(error),
  });
  // An archived chat has no page, so it comes back to be read.
  return (found: FoundChat) => (found.chat.archivedAt ? restore.mutate(found) : open(found));
}

/** Archives a chat by id, with a way back. Leaves its page if it is the open one. */
export function useArchive(openId: string | undefined) {
  const { client } = useSession();
  const navigate = useNavigate();
  const update = useArchived();
  return useMutation({
    mutationFn: (id: string) => client.setArchived(id, true),
    onSuccess: (task, id) => {
      update(task);
      const left = id === openId;
      undoToast({
        did: "Archived",
        noun: ["chat", "chats"],
        undo: async () => {
          update(await client.setArchived(id, false));
          // Bring back the page it left.
          if (left) void navigate(`/c/${id}`);
        },
      });
      // In place of the chat, so Back can't return to it.
      if (left) void navigate("/", { replace: true });
    },
    onError: (error) => notice.failure(error),
  });
}

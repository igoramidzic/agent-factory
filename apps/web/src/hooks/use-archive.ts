import type { TaskDetailDto } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";
import { undoToast } from "@/lib/undo-toast";

/** Archives a chat by id, with a way back. Leaves its page if it is the open one. */
export function useArchive(openId: string | undefined) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = (task: TaskDetailDto) => {
    applyTaskChange(queryClient, { kind: "upsert", task });
    // It left the lists, or came back: read them again where they are shown.
    void queryClient.invalidateQueries({ queryKey: ["tasks", "all"] });
  };
  return useMutation({
    mutationFn: (id: string) => client.setArchived(id, true),
    onSuccess: (task, id) => {
      update(task);
      const left = id === openId;
      undoToast("Chat archived", {
        undoing: "Restoring chat…",
        undone: "Chat restored",
        undo: async () => {
          update(await client.setArchived(id, false));
          // Bring back the page it left.
          if (left) void navigate(`/c/${id}`);
        },
      });
      // In place of the chat, so Back can't return to it.
      if (left) void navigate("/", { replace: true });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

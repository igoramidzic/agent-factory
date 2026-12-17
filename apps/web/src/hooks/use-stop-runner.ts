import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** Cancel the active task. The idle workspace can be released separately. */
export function useStopRunner() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => client.cancel(taskId),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["runners"] });
    },
  });
}

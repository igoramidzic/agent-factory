import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import { applyTaskChange } from "@/lib/task-updates";

/** Stop a runner by cancelling the task it is on: with nothing left to do, it exits. */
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

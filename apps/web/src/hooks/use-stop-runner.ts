import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";

/** Stop a runner by cancelling the task it is on: with nothing left to do, it exits. */
export function useStopRunner() {
  const { client } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => client.cancel(taskId),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["runners"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}

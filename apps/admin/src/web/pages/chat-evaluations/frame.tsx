/** What several pages about the evaluations of the chats show. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScaleIcon, SquareIcon } from "lucide-react";
import type { ChatEvaluationRow, ChatRunner } from "@af/admin-api";
import { Panel } from "@/components/page";
import { Refusal } from "@/components/refusal";
import { Button } from "@/components/ui/button";
import { post, useApi, type Json } from "@/lib/api";

/** Everything that is shown of the evaluations can depend on what was changed. */
export function useChange<T = void>(change: (input: T) => Promise<unknown>, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => onDone?.(),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => String(path).startsWith("/chat-evaluations"),
      }),
  });
}

/** Nothing is lost by it: what is left can go on later. */
export function StopButton({
  evaluation: { id, stopped },
}: {
  evaluation: Pick<Json<ChatEvaluationRow>, "id" | "stopped">;
}) {
  const stop = useChange(() => post(`/chat-evaluations/${id}/stop`));
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Refusal error={stop.error} />
      <Button
        variant="outline"
        disabled={stop.isPending || !!stopped}
        onClick={() => stop.mutate()}
      >
        <SquareIcon />
        {stopped ? "Stopping…" : "Stop"}
      </Button>
    </span>
  );
}

/** Beside the name of an evaluation that tries a judge. The others are what one expects. */
export const JudgeLabel = () => (
  <span className="inline-flex shrink-0 items-center gap-1 text-[0.75rem] font-normal whitespace-nowrap text-muted-foreground">
    <ScaleIcon aria-hidden="true" className="size-3.5 shrink-0" />
    Judge
  </span>
);

/** Why the last evaluation came to an end too early. */
export function BrokenRunner() {
  const { data: runner } = useApi<ChatRunner>("/chat-evaluations/runner", {}, { every: 10_000 });
  if (runner?.state !== "broken") return null;
  return (
    <Panel className="grid gap-3 border-l-2 border-warning p-4 max-md:[border-inline:0]">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">The last evaluation ended with an error</h2>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">
          This is what it said last. To try again, let an evaluation go on or start one.
        </p>
      </div>
      {runner.said.length > 0 && (
        <pre className="max-h-48 overflow-auto bg-muted/50 p-3 font-mono text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {runner.said.join("\n")}
        </pre>
      )}
    </Panel>
  );
}

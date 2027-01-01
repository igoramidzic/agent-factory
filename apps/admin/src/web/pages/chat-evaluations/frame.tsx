/** What several pages about the evaluations of the chats show. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScaleIcon, SquareIcon } from "lucide-react";
import type { ChatEvaluationRow, ChatRunner } from "@af/admin-api";
import { RunnerPanel } from "@/components/evaluations/runner-panel";
import { Refusal } from "@/components/refusal";
import { Ago } from "@/components/time";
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

/** Why nothing that is started here would run, and what to do about it. */
export function ChatRunnerNotice() {
  const { data: runner } = useApi<ChatRunner>("/chat-evaluations/runner", {}, { every: 10_000 });
  if (!runner || runner.state === "ready") return null;
  const { state, seenAt, said } = runner;
  const [title, text] = {
    new: [
      "The evaluator has not started yet",
      "It starts together with the service of the chats, which takes about a minute. If this message stays, look for “The chat evaluator ended” in the log of that service.",
    ],
    gone: [
      "The evaluator is not running",
      <>
        It was last seen <Ago at={seenAt} />. An evaluation that you start now waits, and begins by
        itself when the evaluator is back. If this message stays, look for “The chat evaluator
        ended” in the log of the chats’ service.
      </>,
    ],
    broken: [
      "The last evaluation ended with an error",
      "This is what it said last. To try again, let an evaluation go on or start one.",
    ],
  }[state];
  return <RunnerPanel title={title} text={text} said={said} />;
}

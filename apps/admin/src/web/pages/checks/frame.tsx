import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CheckRunner } from "@af/admin-api";
import { Panel } from "@/components/page";
import { useApi } from "@/lib/api";
import { to } from "@/lib/links";

/** Where a page of one run, or of a part of it, belongs. */
export const ABOVE = { label: "Test chats", to: to.checks() };

/** Everything that is shown of the test chats can depend on what was changed. */
export function useChange(change: () => Promise<unknown>, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => onDone?.(),
    onSettled: () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [path] }) => String(path).startsWith("/checks"),
      }),
  });
}

/** Why the last run came to an end too early. */
export function BrokenRunner() {
  const { data: runner } = useApi<CheckRunner>("/checks/runner", {}, { every: 10_000 });
  if (runner?.state !== "broken") return null;
  return (
    <Panel className="grid gap-3 border-l-2 border-warning p-4 max-md:[border-inline:0]">
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">The last run ended with an error</h2>
        <p className="max-w-3xl leading-relaxed text-muted-foreground">
          The process that holds the test chats on this machine has ended. This is what it said
          last. To try again, let a run go on or start one.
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

import {
  branchIssue,
  type ChatRepository,
  type Draft,
  type DraftAction,
} from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { taskChangesKey } from "@/hooks/use-changes";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

/** What needs a decision before the draft can go on: a branch it cannot be pushed to or interrupted work. */
export function DraftControls({
  draft,
  busy,
  repository,
}: {
  draft: Draft;
  busy: boolean;
  /** Whose draft it is, unless it is of the one the chat is recorded in. */
  repository?: ChatRepository | undefined;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { id, current, partial, headSha, base } = draft;
  const change = useMutation({
    mutationFn: (body: DraftAction) =>
      repository ? client.draftAction(id, body, repository) : client.draftAction(id, body),
    onSuccess: (changes) => cache.setQueryData(taskChangesKey(id, repository), changes),
    onSettled: () => cache.invalidateQueries({ queryKey: taskChangesKey(id) }),
  });
  const action = (label: string, kind: "resume" | "drop") => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy || change.isPending}
      onClick={() => {
        if (window.confirm(label + "? This affects only your draft. Earlier saved edits stay."))
          change.mutate({
            action: kind,
            requestId: crypto.randomUUID(),
            expectedRevision: current?.id ?? null,
            expectedPartial: partial?.revision.id ?? null,
          });
      }}
    >
      {label}
    </Button>
  );
  const issue = branchIssue(draft);
  if (!partial && !issue && !change.error) return null;
  return (
    <div className="grid max-h-[42%] shrink-0 gap-2 overflow-auto border-b border-input px-3 py-1.5">
      {issue && (
        <p role="alert">
          {headSha ? "Branch moved to " + headSha.slice(0, 8) : "Branch unavailable"}. This draft
          stays on {base.sha.slice(0, 8)}. Start a new chat to work on the latest head.
        </p>
      )}
      {partial && (
        <p role="alert">
          Interrupted · These changes include partial work from turn {partial.revision.turn}. Resume
          keeps those edits.
        </p>
      )}
      {partial && draft.editable !== false && (
        <div className="flex flex-wrap gap-1">
          {action("Resume partial work", "resume")}
          {action("Discard partial work", "drop")}
        </div>
      )}
      {change.error && (
        <p role="alert" className="text-negative">
          {errorMessage(change.error)}
        </p>
      )}
    </div>
  );
}

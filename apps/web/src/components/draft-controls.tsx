import type { Draft, DraftAction } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HistoryIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

export type DraftView = "All changes" | "Unpublished" | "Last edit" | "Partial";
export function DraftControls({
  draft,
  view,
  onView,
  busy,
  unpublished,
}: {
  draft: Draft;
  view: DraftView;
  onView: (value: DraftView) => void;
  busy: boolean;
  unpublished: boolean;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [target, setTarget] = useState("");
  const { id, current, partial, history, headSha, base } = draft;
  const change = useMutation({
    mutationFn: (body: DraftAction) => client.draftAction(id, body),
    onSuccess: (changes) => {
      cache.setQueryData(["task-changes", id], changes);
      setTarget("");
      onView("All changes");
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ["task-changes", id] }),
  });
  const action = (label: string, kind: DraftAction["action"], disabled = false) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy || change.isPending || disabled}
      onClick={() => {
        if (
          window.confirm(
            label + "? This affects only your draft. Completed revisions stay in history.",
          )
        )
          change.mutate({
            action: kind,
            requestId: crypto.randomUUID(),
            expectedRevision: current?.id ?? null,
            expectedPartial: partial?.revision.id ?? null,
            ...(kind === "restore" && { target }),
          });
      }}
    >
      {label}
    </Button>
  );
  const views: DraftView[] = ["All changes"];
  if (draft.allChanges && unpublished) views.push("Unpublished");
  if (draft.latest.length) views.push("Last edit");
  if (partial) views.push("Partial");
  const recovery =
    draft.editable !== false && !partial && current && current.action !== "published";
  if (views.length === 1 && !recovery && headSha === base.sha && !change.error) return null;
  return (
    <div className="grid max-h-[42%] shrink-0 gap-2 overflow-auto border-b border-input px-3 py-1.5">
      <div role="group" aria-label="Compare changes" className="flex flex-wrap items-center gap-1">
        {views.length > 1 &&
          views.map((name) => (
            <Button
              key={name}
              type="button"
              size="sm"
              variant={view === name ? "secondary" : "ghost"}
              aria-pressed={view === name}
              onClick={() => onView(name)}
            >
              {name}
            </Button>
          ))}
        {recovery && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <HistoryIcon />
            Revision history
          </Button>
        )}
      </div>
      {headSha !== base.sha && (
        <p role="alert">
          {headSha ? "Branch moved to " + headSha.slice(0, 8) : "Branch unavailable"}. This draft
          stays on {base.sha.slice(0, 8)}. Start a new chat to work on the latest head.
        </p>
      )}
      {partial && (
        <p role="alert">
          Interrupted · Review partial work from turn {partial.revision.turn}. Resume keeps these
          edits as a new revision.
        </p>
      )}
      {partial && draft.editable !== false && (
        <div className="flex flex-wrap gap-1">
          {action("Resume partial work", "resume")}
          {action("Discard partial work", "drop")}
        </div>
      )}
      {expanded && recovery && (
        <div className="mt-2 flex flex-wrap gap-1">
          <select
            aria-label="Earlier revision"
            className="max-w-full truncate rounded border bg-background p-1"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">Earlier revision</option>
            {history.slice(1).map((r) => (
              <option key={r.id} value={r.id} disabled={r.historical}>
                {r.historical ? "Earlier base · " : ""}
                Turn {r.turn} · {r.action} · {r.id.slice(0, 8)}
              </option>
            ))}
          </select>
          {action("Restore", "restore", !target)}
          {action("Undo last edit", "undo")}
          {action("Discard all", "discard")}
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

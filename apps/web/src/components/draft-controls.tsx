import type { Draft, DraftAction } from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  CheckTiming,
  DraftWarning,
  SetupIssue,
  setupStatus,
  UncertainIssue,
  uncertainStatus,
} from "./command-progress";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { errorMessage } from "@/lib/format";

export type DraftView = "All changes" | "Last edit" | "Partial";
export function DraftControls({
  draft,
  view,
  onView,
  busy,
}: {
  draft: Draft;
  view: DraftView;
  onView: (value: DraftView) => void;
  busy: boolean;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const [target, setTarget] = useState("");
  const { id, current, partial, history, checks, headSha, base } = draft;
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
  const latest = checks.filter((c) => c.current);
  const failed = latest.some((c) => c.result.failure || c.result.exitCode !== 0);
  return (
    <div className="grid max-h-[42%] shrink-0 gap-2 overflow-auto border-b border-input px-4 py-3">
      <div className="flex flex-wrap items-center gap-2" role="status">
        <strong>{current ? "Saved · " + current.id.slice(0, 8) : "No completed draft"}</strong>
        <span className="text-muted-foreground">
          {latest[0]?.result.failure === "setup"
            ? setupStatus(latest[0].result.setupFailure)
            : failed
              ? "Failing or incomplete checks"
              : latest.length
                ? "Commands exited 0 · review output"
                : "No current checks"}
        </span>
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
      <div role="group" aria-label="Compare changes" className="flex flex-wrap gap-1">
        {(["All changes", "Last edit", "Partial"] as const).map(
          (name) =>
            (name !== "Partial" || partial) && (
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
            ),
        )}
      </div>
      {checks.length > 0 && (
        <details>
          <summary className="cursor-pointer">Check history ({checks.length})</summary>
          {checks.map((c) => (
            <details className="mt-1 ml-2 wrap-anywhere" key={c.id}>
              <summary className="cursor-pointer">
                {c.baseline ? "Base comparison" : c.current ? "Current" : "Stale"} ·{" "}
                {c.result.failure === "setup"
                  ? setupStatus(c.result.setupFailure)
                  : c.result.failure === "uncertain"
                    ? uncertainStatus(c.result)
                    : (c.result.failure ?? "Exit " + c.result.exitCode)}{" "}
                · {c.operation.command}
              </summary>
              <p>
                {c.revision?.slice(0, 8) ?? "Base"} · {c.operation.cwd}
              </p>
              <CheckTiming result={c.result} timing={c.result.timing} />
              <DraftWarning changes={c.result.changes} />
              {c.result.failure === "setup" && <SetupIssue failure={c.result.setupFailure} />}
              {c.result.failure === "uncertain" && <UncertainIssue result={c.result} />}
              {(c.result.stdout || c.result.stderr) && (
                <pre className="whitespace-pre-wrap">
                  {c.result.stdout + "\n" + c.result.stderr}
                </pre>
              )}
            </details>
          ))}
        </details>
      )}
      {draft.editable === false ? (
        <p>Editing and recovery actions are unavailable. You can still inspect saved changes.</p>
      ) : partial ? (
        <div className="flex flex-wrap gap-1">
          {action("Resume partial work", "resume")}
          {action("Discard partial work", "drop")}
        </div>
      ) : (
        <details>
          <summary className="cursor-pointer">Revision history ({history.length})</summary>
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
        </details>
      )}
      {change.error && (
        <p role="alert" className="text-negative">
          {errorMessage(change.error)}
        </p>
      )}
    </div>
  );
}

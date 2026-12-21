import {
  serviceNames,
  memoryKillExplanation,
  setupExplanation,
  type SetupFailure,
  type ExecutionResult,
} from "@af/core/api-contract";
import { useNow } from "@/hooks/use-now";
import type { CommandItem } from "@/lib/activity";
import { formatElapsed, formatDuration } from "@/lib/format";
import { STEP_LABEL } from "@/lib/steps";

export function commandLabel(item: CommandItem) {
  if (item.draftStep) return STEP_LABEL["draft." + item.draftStep];
  if (item.edits && item.phase === "running") return STEP_LABEL["draft.editing"];
  if (item.startingServices) return "Starting " + serviceNames(item.startingServices);
  if (item.phase === "setup" && item.progress?.registry)
    return {
      npm: "Downloading Node.js packages",
      python: "Downloading Python packages",
      dotnet: "Downloading NuGet packages",
    }[item.progress.registry];
  return STEP_LABEL["execution." + item.phase];
}

export function CommandProgress({ item }: { item: CommandItem }) {
  const now = useNow();
  const running = !item.edits && item.phase === "running" && !item.draftStep;
  const step = item.progress;
  const limit = running ? item.operation.timeoutSeconds : step && step.timeoutMs / 1000;
  return (
    <>
      <span className="font-medium text-foreground">{commandLabel(item)}</span>
      {step && step.total > 1 && (
        <span>
          Step {step.step} of {step.total}
        </span>
      )}
      <span className="tabular-nums">
        {formatElapsed(now - Date.parse(item.phaseAt ?? item.at))}
        {limit && " · " + limit + "s limit"}
      </span>
    </>
  );
}

export function CheckTiming({
  result,
  timing,
}: {
  result?: ExecutionResult;
  timing: ExecutionResult["timing"];
}) {
  const details = [
    timing.restoreMs !== undefined && "Restore " + formatDuration(timing.restoreMs),
    timing.setupMs !== undefined && !result?.warm && "Setup " + formatDuration(timing.setupMs),
    result?.services && "Started " + serviceNames(result.services),
    typeof result?.durationMs === "number" &&
      (!result.failure || result.failure === "timeout") &&
      "Command " + formatDuration(result.durationMs),
  ].filter(Boolean);
  return details.length ? (
    <p className="tabular-nums text-muted-foreground">{details.join(" · ")}</p>
  ) : null;
}

/** Saving a shell edit can fail independently of the command's exit code. */
export function DraftWarning({ changes }: { changes: ExecutionResult["changes"] }) {
  if (!changes?.unsaved.length && !changes?.incomplete) return null;
  return (
    <div className="min-w-0 text-xs wrap-anywhere text-warning">
      {changes.incomplete && (
        <p>Some workspace changes may be missing. Check the draft before publishing.</p>
      )}
      {changes.unsaved.length > 0 && (
        <details>
          <summary className="w-fit cursor-pointer">Changes not saved to the draft</summary>
          <ul className="mt-1 grid gap-1 pl-4 font-mono text-foreground">
            {changes.unsaved.map((path, index) => (
              <li key={index}>{path}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function uncertainStatus(result: ExecutionResult) {
  return result.oomKilled ? "Out of memory" : "Outcome unknown";
}

export function UncertainIssue({ result }: { result: ExecutionResult }) {
  return (
    <p>
      {result.oomKilled
        ? memoryKillExplanation
        : "The box stopped responding. The command may have run. It was not retried."}
    </p>
  );
}

export function setupStatus(failure?: SetupFailure) {
  return failure?.reason === "service" ? "Service startup failed" : "Tests did not run";
}

export function SetupIssue({ failure }: { failure?: SetupFailure }) {
  return <p className="wrap-anywhere">{setupExplanation(failure)}</p>;
}

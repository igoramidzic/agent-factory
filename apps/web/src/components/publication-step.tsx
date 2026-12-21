import type { Publication, PublicationEvent } from "@af/core/api-contract";
import { ArrowUpFromLineIcon } from "lucide-react";
import type { TimelineItem } from "@/lib/activity";
import { useNow } from "@/hooks/use-now";
import { formatElapsed } from "@/lib/format";

export const status: Record<Publication["phase"], string> = {
  preparing: "Checking the base and draft, then running independent review…",
  ready: "Ready for your confirmation",
  queued: "Waiting to publish…",
  pushing: "Pushing the commit…",
  pushed: "Branch pushed. Checking the request…",
  creating: "Creating the draft request…",
  finishing: "Finishing the request…",
  reconciling: "Checking the remote…",
  uncertain: "Remote result unknown",
  missing: "Branch pushed",
  blocked: "Publication blocked",
  stopped: "Publication stopped",
  published: "Published",
};
const operationLabel = {
  "pull-request": "Create PR",
  "merge-request": "Create MR",
  push: "Push branch",
  commit: "Commit and push",
};

function stepLabel({ phase, progress }: PublicationEvent) {
  if (phase !== "preparing") return status[phase];
  switch (progress?.step) {
    case "building":
      return "Building the candidate commit";
    case "setup":
      return "Preparing the " + progress.target + " environment";
    case "check":
      return (
        "Running " +
        progress.target +
        " check " +
        progress.index +
        " of " +
        progress.total +
        (progress.kind ? " · " + progress.kind : "")
      );
    case "review":
      return "Running independent review";
    case "rechecking":
      return "Rechecking the destination";
    default:
      return "Preparing publication";
  }
}

function Elapsed({ at }: { at: string }) {
  const now = useNow();
  return (
    <span className="tabular-nums text-muted-foreground">
      {formatElapsed(now - Date.parse(at))}
    </span>
  );
}

export function PublicationStep({
  item,
}: {
  item: Extract<TimelineItem, { kind: "publication" }>;
}) {
  const { receipt, at, steps } = item;
  const active = publishing(receipt);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ArrowUpFromLineIcon className="size-4 text-muted-foreground" />
        {receipt.operation && (
          <span className="font-medium">{operationLabel[receipt.operation]}</span>
        )}
        <span role="status" className={active ? "shimmer" : "text-muted-foreground"}>
          {stepLabel(receipt)}
        </span>
        {active && <Elapsed at={at} />}
        {receipt.link && (
          <a className="underline" href={receipt.link.url} target="_blank" rel="noreferrer">
            Request #{receipt.link.number}
          </a>
        )}
      </div>
      <div className="pl-6 text-xs wrap-anywhere text-muted-foreground">
        {receipt.repository} · {receipt.branch} → {receipt.target}
        {receipt.pushed && " · pushed " + receipt.commit?.slice(0, 12)}
        {steps.length > 0 && (
          <details className="mt-1">
            <summary className="w-fit cursor-pointer hover:text-foreground">
              Publication history
            </summary>
            <ol className="mt-1 grid gap-1">
              {steps.map((previous, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span>{stepLabel(previous.receipt)}</span>
                  <span className="shrink-0 tabular-nums">
                    {formatElapsed(Date.parse(steps[i + 1]?.at ?? at) - Date.parse(previous.at))}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </>
  );
}

export function publishing(a?: Pick<Publication, "phase">) {
  return (
    !!a &&
    ["preparing", "queued", "pushing", "pushed", "creating", "finishing", "reconciling"].includes(
      a.phase,
    )
  );
}

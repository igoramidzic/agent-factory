import type { Publication, PublicationEvent } from "@af/core/api-contract";
import { createContext, useContext } from "react";
import { ArrowRightIcon, GitPullRequestIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isGitLabRequest } from "@/lib/format";

export const status: Record<Publication["phase"], string> = {
  preparing: "Preparing publication…",
  ready: "Ready for your confirmation",
  queued: "Waiting to publish…",
  pushing: "Pushing the commit…",
  pushed: "Branch pushed. Checking the request…",
  creating: "Creating the request…",
  finishing: "Finishing the request…",
  reconciling: "Checking the remote…",
  uncertain: "Remote result unknown",
  missing: "Branch pushed",
  blocked: "Publication blocked",
  stopped: "Publication stopped",
  published: "Published",
};
const activeLabel = {
  "pull-request": "Creating PR…",
  "merge-request": "Creating MR…",
  push: "Pushing branch…",
  commit: "Pushing commit…",
};

export type RequestLink = NonNullable<PublicationEvent["link"]>;
export const OpenRequest = createContext<((link: RequestLink) => void) | undefined>(undefined);

export function PublicationStep({ receipt }: { receipt: PublicationEvent }) {
  const open = useContext(OpenRequest);
  const { operation, phase, link } = receipt;
  if (phase === "published" && link) {
    const mr = operation === "merge-request" || isGitLabRequest(link.url);
    const label = (mr ? "MR !" : "PR #") + link.number;
    if (open)
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit gap-2"
          aria-label={label + " Open in panel"}
          onClick={() => open(link)}
        >
          <GitPullRequestIcon aria-hidden="true" />
          {label}
          <span className="ml-1 border-l border-input pl-2 text-xs font-normal text-muted-foreground">
            Open in panel
          </span>
          <ArrowRightIcon aria-hidden="true" className="text-muted-foreground" />
        </Button>
      );
    return (
      <a
        className="w-fit text-sm font-medium underline underline-offset-4"
        href={link.url}
        target="_blank"
        rel="noreferrer"
      >
        {label}
      </a>
    );
  }
  const active = publishing(receipt);
  return (
    <span
      role="status"
      className={active ? "shimmer w-fit text-xs" : "text-xs text-muted-foreground"}
    >
      {active ? (operation ? activeLabel[operation] : "Publishing…") : status[phase]}
    </span>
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

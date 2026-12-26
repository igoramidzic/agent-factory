import type { RepositoryRequest, RepositoryRequests } from "@af/core/api-contract";
import {
  ChevronsRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleXIcon,
  CogIcon,
  type LucideIcon,
} from "lucide-react";

/** Each host's own words for the same thing, so the list reads the way it does there. */
export const REQUEST_WORDS = {
  github: {
    many: "Pull requests",
    some: "pull requests",
    host: "GitHub",
    sign: "#",
    runs: "Checks",
  },
  gitlab: {
    many: "Merge requests",
    some: "merge requests",
    host: "GitLab",
    sign: "!",
    runs: "Pipeline",
  },
} as const satisfies Record<RepositoryRequests["provider"], Record<string, string>>;

/** Never told by colour alone: each state of a pipeline has its own icon and word. */
export const CHECKS: Record<
  NonNullable<RepositoryRequest["checks"]>,
  { label: string; icon: LucideIcon; tone: string }
> = {
  passed: { label: "passed", icon: CircleCheckIcon, tone: "text-positive" },
  failed: { label: "failed", icon: CircleXIcon, tone: "text-negative" },
  running: { label: "running", icon: CircleDotIcon, tone: "text-info" },
  pending: { label: "pending", icon: CirclePauseIcon, tone: "text-warning" },
  canceled: { label: "canceled", icon: CircleSlashIcon, tone: "text-muted-foreground" },
  skipped: { label: "skipped", icon: ChevronsRightIcon, tone: "text-muted-foreground" },
  manual: { label: "waiting for a manual action", icon: CogIcon, tone: "text-muted-foreground" },
};

export function RequestLabels({ labels }: { labels: RepositoryRequest["labels"] }) {
  return labels.map((label) => (
    <span
      key={label.name}
      className="flex max-w-40 items-center gap-1 border border-input px-1.5 py-0.5"
    >
      {label.color && (
        <span
          aria-hidden="true"
          className="size-2 shrink-0"
          style={{ backgroundColor: label.color }}
        />
      )}
      <span className="truncate">{label.name}</span>
    </span>
  ));
}

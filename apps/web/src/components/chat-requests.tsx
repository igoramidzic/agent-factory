import type { ChatRequestDto } from "@af/core/api-contract";
import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  type LucideIcon,
} from "lucide-react";
import { HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";

interface Look {
  label: string;
  icon: LucideIcon;
  tone: string;
}
const LOOKS = {
  open: { label: "Open", icon: GitPullRequestIcon, tone: "text-positive" },
  draft: { label: "Draft", icon: GitPullRequestDraftIcon, tone: "text-muted-foreground" },
  // Purple, as both hosts' users know it, and apart from the blue dot beside it.
  merged: {
    label: "Merged",
    icon: GitMergeIcon,
    tone: "text-violet-600 dark:text-violet-400",
  },
  closed: { label: "Closed", icon: GitPullRequestClosedIcon, tone: "text-negative" },
  unknown: { label: "State unavailable", icon: GitPullRequestIcon, tone: "text-muted-foreground" },
} satisfies Record<string, Look>;

export const lookOf = ({ state, draft }: ChatRequestDto): Look =>
  LOOKS[state === null ? "unknown" : state === "open" && draft ? "draft" : state];

/** An open request says how its checks are doing, when there is something to say. */
function statusOf(request: ChatRequestDto): Look {
  const look = lookOf(request);
  if (request.state !== "open") return look;
  if (request.checks === "failed")
    return { ...look, label: "Checks failed", tone: "text-negative" };
  if (request.checks === "running" || request.checks === "pending")
    return { ...look, label: "Checks running" };
  return look;
}

export const nameOf = ({ provider, number }: Pick<ChatRequestDto, "provider" | "number">) =>
  provider === "gitlab" ? `!${number}` : `#${number}`;

/** What still needs someone comes first. Within a state, the newest push does. */
const ORDER = ["open", "merged", "closed", null];
export const byState = (requests: readonly ChatRequestDto[]) =>
  requests.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

/**
 * On a chat's row: the state of the request it opened or pushed to, and how many there are.
 * Pointing at it opens the card.
 */
export function ChatRequestMark({ requests }: { requests: readonly ChatRequestDto[] }) {
  const lead = byState(requests)[0];
  if (!lead) return null;
  const { icon: Icon, tone } = lookOf(lead);
  return (
    <HoverCardTrigger asChild>
      <span
        // Empty, so the row's tooltip does not show beside the card.
        title=""
        className="-mx-1 flex h-6 shrink-0 items-center gap-1 px-1 text-xs font-normal text-muted-foreground tabular-nums hover:text-foreground data-[state=open]:text-foreground"
      >
        <span className="sr-only">
          ,{" "}
          {requests
            .map(
              (request) =>
                `${request.provider === "gitlab" ? "merge" : "pull"} request ${nameOf(request)} ${statusOf(request).label.toLowerCase()}`,
            )
            .join(", ")}
        </span>
        <Icon
          aria-hidden="true"
          data-slot="chat-request"
          // Not `data-state`: a row takes an open one in it for its open menu.
          data-request={lead.state ?? "unknown"}
          className={cn("size-3.5", tone)}
        />
        {requests.length > 1 && <span aria-hidden="true">{requests.length}</span>}
      </span>
    </HoverCardTrigger>
  );
}

/** Beside the mark while it is pointed at: each request, which opens on its host. */
export function ChatRequestCard({ requests }: { requests: readonly ChatRequestDto[] }) {
  return (
    <HoverCardContent
      side="right"
      align="start"
      // Past the row's options button, to stand beside the row.
      sideOffset={36}
      collisionPadding={8}
      className="max-h-(--radix-hover-card-content-available-height) w-88 max-w-[calc(100vw-1rem)] overflow-y-auto p-1"
    >
      <ul aria-label="Pull and merge requests">
        {requests.map((request) => {
          const { icon: Icon, label, tone } = statusOf(request);
          const { additions, deletions } = request;
          return (
            <li key={request.url}>
              <a
                href={request.url}
                target="_blank"
                rel="noreferrer"
                className="grid gap-1 px-2 py-1.5 outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="truncate text-[0.8125rem]">
                  {request.title ?? `${request.repository} ${nameOf(request)}`}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <Icon aria-hidden="true" className={cn("size-3 shrink-0", tone)} />
                  <span className={cn("shrink-0", tone)}>{label}</span>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-0 truncate">{request.repository}</span>
                  <span className="shrink-0">{nameOf(request)}</span>
                  {additions !== null && deletions !== null && (
                    <span className="ml-auto flex shrink-0 gap-1 pl-1 tabular-nums">
                      <span className="text-positive">+{additions.toLocaleString("en-US")}</span>
                      <span className="text-negative">−{deletions.toLocaleString("en-US")}</span>
                    </span>
                  )}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </HoverCardContent>
  );
}

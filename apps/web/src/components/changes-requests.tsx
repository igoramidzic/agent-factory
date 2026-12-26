import type { ChatRequestDto, Draft } from "@af/core/api-contract";
import { EllipsisIcon, ExternalLinkIcon, FileDiffIcon, LinkIcon } from "lucide-react";
import { byState, lookOf, nameOf } from "@/components/chat-requests";
import { CHECKS, REQUEST_WORDS } from "@/components/requests-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

export const isOf = (draft: Draft | undefined, { url }: Pick<ChatRequestDto, "url">) =>
  draft?.published?.link?.url === url;

/**
 * The chat's requests, with the ones its drafts were published to. Those are known before the
 * list says so, and where no host is asked at all.
 */
export function withPublished(
  requests: readonly ChatRequestDto[],
  drafts: readonly (Draft | undefined)[],
): ChatRequestDto[] {
  const missing = drafts.flatMap((draft): ChatRequestDto[] => {
    const published = draft?.published;
    const link = published?.link;
    if (!link || requests.some(({ url }) => url === link.url)) return [];
    return [
      {
        chatId: draft!.id,
        provider: draft!.base.provider === "gitlab" ? "gitlab" : "github",
        repository: published.repository,
        number: link.number,
        url: link.url,
        title: published.request?.title.replace(/^Draft: /, "") ?? null,
        state: null,
        draft: false,
        checks: null,
        additions: null,
        deletions: null,
      },
    ];
  });
  return [...missing, ...byState(requests)];
}

/** How far an open request's checks are: what passed, out of all that count. */
function Checks({
  request: { state, checks, checkCounts, provider },
}: {
  request: ChatRequestDto;
}) {
  if (state !== "open" || !checks) return null;
  const { icon: Icon, label, tone } = CHECKS[checks];
  const waiting = checks === "running" || checks === "pending";
  const title = `${REQUEST_WORDS[provider].runs} ${label}${
    checkCounts ? `, ${checkCounts.passed} of ${checkCounts.total} passed` : ""
  }`;
  return (
    <span title={title} className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
      <span className="sr-only">{title}</span>
      {waiting ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      ) : (
        <Icon aria-hidden="true" className={cn("size-3.5", tone)} />
      )}
      {checkCounts && (
        <span aria-hidden="true">
          {checkCounts.passed}/{checkCounts.total}
        </span>
      )}
    </span>
  );
}

/** In the details: each request the chat opened or pushed to, and how it is doing. */
export function ChangesRequests({
  requests,
  onOpen,
  onViewChanges,
}: {
  requests: readonly ChatRequestDto[];
  /** Opens one beside the chat. Without it, the request opens on its host. */
  onOpen: (request: ChatRequestDto) => (() => void) | undefined;
  /** Opens the changes that were published to it, when the chat still has them. */
  onViewChanges: (request: ChatRequestDto) => (() => void) | undefined;
}) {
  if (!requests.length) return null;
  return (
    <ul aria-label="Pull and merge requests">
      {requests.map((request) => {
        const { icon: Icon, label, tone } = lookOf(request);
        const { provider, additions, deletions, url } = request;
        const kind = provider === "gitlab" ? "Merge request" : "Pull request";
        const name = nameOf(request);
        const title = request.title ?? `${kind} ${name}`;
        const open = onOpen(request);
        const view = onViewChanges(request);
        const opener = {
          title,
          "aria-label": `${kind} ${name} ${title}`,
          className:
            "block min-w-0 flex-1 cursor-pointer truncate text-left text-foreground outline-none hover:underline hover:underline-offset-4 focus-visible:ring-1 focus-visible:ring-ring",
        };
        return (
          <li key={url} className="flex min-w-0 gap-2.5 py-1.5">
            <span title={label} className="flex h-6 shrink-0 items-center">
              <Icon aria-hidden="true" className={cn("size-4", tone)} />
              <span className="sr-only">{label}</span>
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex h-6 items-center gap-2">
                {open ? (
                  <button type="button" onClick={open} {...opener}>
                    {title}
                  </button>
                ) : (
                  <a href={url} target="_blank" rel="noreferrer" {...opener}>
                    {title}
                  </a>
                )}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      title="Options"
                      aria-label={`Options for ${name}`}
                      className="-mr-1.5 size-6 shrink-0"
                    >
                      <EllipsisIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    {view && (
                      <DropdownMenuItem onSelect={view}>
                        <FileDiffIcon />
                        View changes
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem asChild>
                      <a href={url} target="_blank" rel="noreferrer">
                        <ExternalLinkIcon />
                        Open in {REQUEST_WORDS[provider].host}
                      </a>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void copyText(url, "Link")}>
                      <LinkIcon />
                      Copy link
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <div className="flex min-h-5 items-center gap-1.5 font-mono text-[0.8125rem] tabular-nums">
                <span>{name}</span>
                {additions !== null && deletions !== null && (
                  <>
                    <span className="text-positive">+{additions.toLocaleString("en-US")}</span>
                    <span className="text-negative">−{deletions.toLocaleString("en-US")}</span>
                  </>
                )}
                <Checks request={request} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

import type { ChatRepository, Draft, PublicationOffer, TaskChanges } from "@af/core/api-contract";
import { FileDiffIcon, GitPullRequestIcon } from "lucide-react";
import { LineCounts } from "@/components/changes-panel";
import { PublishButton } from "@/components/publication";
import type { RequestLink } from "@/components/publication-step";
import type { ChangeCounts } from "@/lib/activity";

/** One repository's draft in the details, with what to do next and where it was published. */
export function ChangesRow({
  draft,
  changes,
  counts,
  name,
  repository,
  showPublication,
  onRequest,
  ...publish
}: {
  draft: Draft;
  changes: TaskChanges;
  counts: ChangeCounts | undefined;
  /** Shown when the chat changed several repositories. */
  name?: string | undefined;
  /** Whose changes they are, unless they are the working repository's. */
  repository?: ChatRepository | undefined;
  showPublication?: boolean;
  /** Opens the request beside the chat. Without it, the link goes to the repository's host. */
  onRequest?: ((link: RequestLink) => void) | undefined;
  busy: boolean;
  offer?: PublicationOffer | undefined;
  onPrompt: (text: string, revision: string) => void;
  onViewChanges: () => void;
}) {
  const hasChanges = changes.files.length > 0;
  const link = draft.published?.link;
  const requestClass =
    "flex min-h-8 items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring";
  const request = link && (
    <>
      <GitPullRequestIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="underline underline-offset-4">
        {draft.base.provider === "github" ? "PR #" : "MR !"}
        {link.number}
      </span>
    </>
  );
  return (
    <div role="group" aria-label={name ? "Changes in " + name : undefined}>
      <div className="flex min-h-9 w-full min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={publish.onViewChanges}
          title={name ? "View changes in " + name : "View changes"}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <FileDiffIcon aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 truncate">
            {name ??
              (counts?.files
                ? counts.files + (counts.files === 1 ? " file" : " files")
                : "View changes")}
          </span>
          {counts && counts.files > 0 && <LineCounts {...counts} />}
        </button>
        {(!link || hasChanges || showPublication) && (
          <PublishButton
            variant="secondary"
            draft={draft}
            repository={repository}
            hasChanges={hasChanges}
            {...publish}
          />
        )}
      </div>
      {link &&
        (onRequest ? (
          <button
            type="button"
            onClick={() => onRequest(link)}
            className={requestClass + " cursor-pointer"}
          >
            {request}
          </button>
        ) : (
          <a href={link.url} target="_blank" rel="noreferrer" className={requestClass}>
            {request} ↗
          </a>
        ))}
    </div>
  );
}

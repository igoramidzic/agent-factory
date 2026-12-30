import type { ChatRepository, Draft, PublicationOffer, TaskChanges } from "@af/core/api-contract";
import { DiffIcon, FileDiffIcon } from "lucide-react";
import { LineCounts } from "@/components/changes-panel";
import { ChangesRequests } from "@/components/changes-requests";
import { PublishButton } from "@/components/publication";
import type { RequestLink } from "@/components/publication-step";
import type { ChatChanges } from "@/hooks/use-changes";
import { countChanges, type ChangeCounts } from "@/lib/changes";
import { isOf } from "@/lib/requests";

/**
 * What one repository's draft holds, with what to do next. Once all of it is in a request,
 * the request's own row stands for it.
 */
function ChangesRow({
  draft,
  changes,
  counts: all,
  name,
  repository,
  showPublication,
  ...publish
}: {
  draft: Draft;
  changes: TaskChanges;
  counts: ChangeCounts | undefined;
  /** Shown when the chat has several repositories. */
  name?: string | undefined;
  /** Whose changes they are, unless they are of the one the chat is recorded in. */
  repository?: ChatRepository | undefined;
  showPublication?: boolean;
  busy: boolean;
  offer?: PublicationOffer | undefined;
  onPrompt: (text: string, revision: string) => void;
  onViewChanges: () => void;
}) {
  const hasChanges = changes.files.length > 0;
  const link = draft.published?.link;
  if (link && !hasChanges && !showPublication) return null;
  // The request's row counts what was pushed. This one counts what was not.
  const counts = link ? countChanges(changes.files) : all;
  const lines = !!counts && counts.additions + counts.deletions > 0;
  return (
    <div
      role="group"
      aria-label={name ? "Changes in " + name : undefined}
      className="flex min-h-9 w-full min-w-0 items-center gap-2"
    >
      <button
        type="button"
        onClick={publish.onViewChanges}
        title={name ? "View changes in " + name : "View changes"}
        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center border border-current"
        >
          <DiffIcon className="size-3" />
        </span>
        {name && <span className="min-w-0 truncate">{name}</span>}
        {lines ? (
          <LineCounts {...counts} />
        ) : (
          !name && (
            <span className="min-w-0 truncate">
              {/* A rename or a binary file changes no lines. */}
              {counts?.files
                ? counts.files + (counts.files === 1 ? " file" : " files")
                : "View changes"}
            </span>
          )
        )}
      </button>
      {draft.readOnly && hasChanges ? (
        <span
          title="You can’t push to this repository, so these changes stay in the chat."
          className="shrink-0 text-xs text-muted-foreground"
        >
          No push access
        </span>
      ) : (
        <PublishButton
          variant="secondary"
          draft={draft}
          repository={repository}
          hasChanges={hasChanges}
          {...publish}
        />
      )}
    </div>
  );
}

/** What a chat changed and the requests it opened, listed with its details. */
export function ChangesSection({
  work,
  offer,
  busy,
  onOpen,
  onPublish,
  repoUrl,
  onRequest,
}: {
  work: ChatChanges;
  /** Public text the agent drafted when it judged the work ready. */
  offer: PublicationOffer | undefined;
  /** The chat cannot take a message now. */
  busy: boolean;
  /** Shows the diffs, of the repository named. */
  onOpen: (repository?: ChatRepository) => void;
  onPublish: (draft: Draft, text: string, revision: string) => void;
  /** The address of the repository whose requests are the only ones that the panel reads. */
  repoUrl: string | null | undefined;
  /** Opens a request beside the chat. Without it, the request opens on its host. */
  onRequest: ((link: RequestLink) => void) | undefined;
}) {
  const {
    changed,
    draft,
    drafts,
    requests,
    others,
    counts,
    locked,
    prepared,
    latest,
    name,
    working,
  } = work;
  if (!drafts.some(({ draft }) => draft) && !requests.length)
    return (
      <button
        type="button"
        onClick={() => onOpen()}
        className="flex h-8 cursor-pointer items-center gap-2.5 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <FileDiffIcon aria-hidden="true" className="size-4 shrink-0" />
        Changes
        {!!counts?.files && <LineCounts {...counts} />}
      </button>
    );
  // Like the project above it: a heading, then the draft with what to do next.
  return (
    <section aria-label="Changes" className="w-full pt-1">
      <h2 className="mb-1 font-medium text-foreground">Changes</h2>
      {changed && draft && (!others.length || !!counts?.files) && (
        <ChangesRow
          draft={draft}
          changes={latest!}
          counts={counts}
          name={name}
          showPublication={locked || prepared}
          busy={busy}
          onPrompt={(text, revision) => onPublish(draft, text, revision)}
          offer={offer}
          onViewChanges={() => onOpen(working)}
        />
      )}
      {others.map(({ repository, name, latest }) => {
        const draft = latest?.draft;
        return (
          draft && (
            <ChangesRow
              key={repository.tla + "/" + repository.repo}
              draft={draft}
              changes={latest}
              counts={countChanges(draft.allChanges ?? latest.files)}
              name={name}
              repository={repository}
              offer={offer}
              // One publication at a time holds the whole chat.
              busy={busy || locked}
              onPrompt={(text, revision) => onPublish(draft, text, revision)}
              onViewChanges={() => onOpen(repository)}
            />
          )
        );
      })}
      <ChangesRequests
        requests={requests}
        onOpen={({ number, url }) =>
          onRequest && repoUrl && url.startsWith(repoUrl.replace(/\/+$/, "") + "/")
            ? () => onRequest({ number, url })
            : undefined
        }
        onViewChanges={(request) => {
          const from = drafts.find(({ draft }) => isOf(draft, request));
          return from && (() => onOpen(from.repository));
        }}
      />
    </section>
  );
}

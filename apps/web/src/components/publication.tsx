import type {
  ChatRepository,
  Draft,
  PublicationAction,
  PublicationOffer,
  ShownPublication,
} from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import {
  ArrowUpFromLineIcon,
  CheckIcon,
  ChevronDownIcon,
  FileDiffIcon,
  GitCommitHorizontalIcon,
  GitPullRequestCreateArrowIcon,
  LoaderIcon,
  PencilIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { NextStep, suggestionKeys, useSuggestionShortcut } from "@/components/next-step";
import { PublicationChecks, PublicationReview, PublishForm } from "@/components/publish-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { status } from "@/components/publication-step";
import { errorMessage } from "@/lib/format";
import { publicationPrompts, publicationRefusals } from "@/lib/publication-prompts";
import { publishing } from "@/lib/changes";
import { taskChangesKey } from "@/hooks/use-changes";
import { useSession } from "@/lib/session";
import { taskKey } from "@/lib/task-updates";

/** What publishing the draft does next, in its host's words. */
export function publishVerb(draft: Pick<Draft, "base" | "published">) {
  const github = draft.base.provider === "github";
  if (draft.published) {
    const link = draft.published.link;
    return {
      label: "Commit",
      hint: link
        ? "Push a commit to " + (github ? "#" : "!") + link.number
        : "Push a commit to " + draft.published.branch,
    };
  }
  if (draft.base.provider === "git")
    return { label: "Push branch", hint: "Push the draft to a new branch" };
  return github
    ? { label: "Create PR", hint: "Open a pull request" }
    : { label: "Create MR", hint: "Open a merge request" };
}

const publishKind = ({ published, base }: Pick<Draft, "base" | "published">) =>
  published ? "commit" : base.provider;

/** What the person asks the agent when they choose to publish. The push needs no other yes. */
const publishPrompt = (draft: Pick<Draft, "base" | "published">) =>
  publicationPrompts[publishKind(draft)];

/**
 * The next step under the latest answer. Yes and no each send the agent a message, as if the
 * person had typed it, and never open anything. A push whose result is not known is looked up again.
 */
export function PublishSuggestion({
  draft,
  repository,
  busy,
  sending,
  onDecline,
  onDismiss,
  onPrompt,
}: {
  draft: Draft;
  /** What its repository is called, in a chat with several. */
  repository?: string | undefined;
  busy: boolean;
  /** The message on its way. To publish, the branch is looked up on the code host first. */
  sending: string | undefined;
  onDecline: (text: string) => void;
  onDismiss: () => void;
  onPrompt: (text: string, revision: string) => void;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { id, current, publication: a } = draft;
  const primary = useRef<HTMLButtonElement>(null);
  const lookup = useMutation({
    mutationFn: (input: PublicationAction) => client.publication(id, input),
    onSuccess: (changes) => cache.setQueryData(taskChangesKey(id), changes),
    onSettled: () =>
      Promise.all([
        cache.invalidateQueries({ queryKey: taskChangesKey(id) }),
        cache.invalidateQueries({ queryKey: taskKey(id) }),
      ]),
  });
  const unknown = a?.phase === "missing" || a?.phase === "uncertain" ? a : undefined;
  const blocked = a?.phase === "blocked" && a.revision === current?.id ? a : undefined;
  const verb = publishVerb(draft);
  const where = repository ? " in " + repository : "";
  const no = publicationRefusals[publishKind(draft)];
  const shortcut = !unknown && !busy;
  useSuggestionShortcut(primary, shortcut);
  const again = (action: "reconcile" | "finish") => {
    const input = { id: unknown!.id, requestId: crypto.randomUUID() };
    lookup.mutate(
      action === "finish"
        ? { ...input, action, approval: unknown!.approval! }
        : { ...input, action },
    );
  };
  return (
    <div
      role="group"
      aria-label="Publish"
      className="mt-3 grid min-w-0 animate-reveal grid-cols-1 gap-3 text-sm wrap-anywhere"
    >
      {(unknown ?? blocked) && (
        <div className="grid gap-1">
          <p role="alert" className="text-warning">
            {(unknown ?? blocked)!.issue ?? status[(unknown ?? blocked)!.phase]}
          </p>
          {blocked?.evidence?.chatChecks && (
            <PublicationChecks checks={blocked.evidence.chatChecks} />
          )}
          {blocked && <p className="text-xs text-muted-foreground">Nothing was pushed</p>}
        </div>
      )}
      <NextStep
        onDecline={unknown ? undefined : () => onDecline(no)}
        declineTitle={`Says “${no}”`}
        declining={sending === no}
        onDismiss={unknown ? undefined : onDismiss}
        dismissLabel="Dismiss publication suggestion"
        busy={busy}
      >
        {unknown ? (
          <>
            {unknown.phase === "missing" && unknown.approval && (
              <Button
                type="button"
                size="sm"
                disabled={busy || lookup.isPending}
                onClick={() => again("finish")}
              >
                {verb.label + where}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || lookup.isPending}
              onClick={() => again("reconcile")}
            >
              Check again
            </Button>
          </>
        ) : (
          <Button
            ref={primary}
            type="button"
            size="sm"
            disabled={busy || !current || !draft.publishable}
            aria-keyshortcuts={shortcut ? "Meta+Enter Control+Enter" : undefined}
            title={`${verb.hint} (${suggestionKeys()})`}
            onClick={() => onPrompt(publishPrompt(draft), current!.id)}
          >
            {sending === publishPrompt(draft) && <LoaderIcon className="animate-spin" />}
            {(verb.label === "Commit" ? "Commit and push" : verb.label) + where}
          </Button>
        )}
      </NextStep>
      {lookup.error && (
        <p role="alert" className="text-negative">
          {errorMessage(lookup.error)}
        </p>
      )}
    </div>
  );
}

/** What the button says of the publication it opens. */
function shownLabel({ phase }: ShownPublication, active: boolean, otherwise: string) {
  if (phase === "preparing") return "Details";
  if (active) return "Publishing";
  if (phase === "missing" || phase === "uncertain") return "Recovery";
  if (phase === "ready") return "Confirm";
  if (phase === "blocked") return "Blocked";
  return otherwise;
}

/** What is known to have reached the host. */
function shownDescription({ pushed, phase }: ShownPublication, active: boolean) {
  if (pushed) return "The branch has been pushed.";
  if (active) return "You can close this window and return here.";
  if (phase === "uncertain") return "A write may have reached the host.";
  return "Nothing has been published from this preview.";
}

/**
 * Beside the changes in the details. The primary action sends the same message as the
 * suggestion in the chat. The menu lets the requester supply exact text by hand.
 */
export function PublishButton({
  draft,
  busy,
  hasChanges,
  offer,
  onViewChanges,
  variant = "outline",
  onPrompt,
  repository,
}: {
  draft: Draft;
  /** Whose draft it is, unless it is of the one the chat is recorded in. */
  repository?: ChatRepository | undefined;
  busy: boolean;
  hasChanges: boolean;
  /** Public text the agent drafted when it judged the work ready. */
  offer?: PublicationOffer | undefined;
  onViewChanges?: () => void;
  /** Quieter in the details. */
  variant?: "outline" | "secondary";
  onPrompt: (text: string, revision: string) => void;
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { id, base, current, published, publication } = draft;
  const [editing, setEditing] = useState<string>();
  const [open, setOpen] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: PublicationAction) =>
      repository ? client.publication(id, input, repository) : client.publication(id, input),
    onSuccess: (changes, input) => {
      setEditing(undefined);
      if (input.action !== "stop") setOpen(false);
      cache.setQueryData(taskChangesKey(id, repository), changes);
    },
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: taskChangesKey(id) }),
        cache.invalidateQueries({ queryKey: taskKey(id) }),
      ]);
    },
  });
  if (!draft.publishable && !publication) return null;

  /** It was prepared from the draft as it is now. */
  const valid =
    !!current &&
    current.id === publication?.revision &&
    current.digest === publication.digest &&
    !draft.partial;
  const active = publishing(publication);
  const recovery = publication?.phase === "missing" || publication?.phase === "uncertain";
  const done = !hasChanges && publication?.phase === "published";
  /** The publication to show. Without one the button starts the next. */
  const shown =
    active ||
    recovery ||
    done ||
    (valid && editing !== publication?.id && publication?.phase !== "stopped")
      ? publication
      : undefined;
  const disabled =
    mutation.isPending || busy || !draft.publishable || !hasChanges || !!draft.partial;
  const verb = publishVerb(draft);
  const label = done ? "Published" : shown ? shownLabel(shown, active, verb.label) : verb.label;
  const StartIcon = published ? GitCommitHorizontalIcon : GitPullRequestCreateArrowIcon;
  const Icon = done ? CheckIcon : shown ? ArrowUpFromLineIcon : StartIcon;
  const openDialog = (form: boolean) => {
    mutation.reset();
    setEditing(form ? publication?.id : undefined);
    setOpen(true);
  };
  const publish = () => {
    if (shown) openDialog(false);
    else if (current) onPrompt(publishPrompt(draft), current.id);
  };
  // In the details everything stays muted until pointed at.
  const quiet = variant === "secondary" && "text-muted-foreground hover:text-foreground";
  return (
    <>
      <div className="inline-flex shrink-0 items-center">
        <Button
          type="button"
          disabled={mutation.isPending || (!shown && disabled)}
          variant={variant}
          size="sm"
          title={shown ? status[shown.phase] : verb.hint}
          onClick={publish}
          className={cn(quiet)}
        >
          {(variant !== "secondary" || shown) && <Icon data-icon="inline-start" />}
          {mutation.isPending && !shown ? "Preparing…" : label}
        </Button>
        {!shown && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={variant}
                size="icon-sm"
                aria-label="More publishing options"
                title="More publishing options"
                className={cn(
                  "w-6",
                  quiet,
                  variant === "outline" ? "-ml-px" : "border-l-foreground/10",
                )}
              >
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => openDialog(true)}>
                <PencilIcon />
                Edit details first
              </DropdownMenuItem>
              {onViewChanges && (
                <DropdownMenuItem onSelect={onViewChanges}>
                  <FileDiffIcon />
                  View changes
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!open && mutation.error && (
        <p role="alert" className="w-full text-negative">
          {errorMessage(mutation.error)}
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) return;
          setEditing(undefined);
          mutation.reset();
        }}
      >
        <DialogContent className="wrap-anywhere sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{shown ? status[shown.phase] : "Publish draft"}</DialogTitle>
            <DialogDescription>
              {shown
                ? shownDescription(shown, active)
                : !published && base.provider !== "git"
                  ? "Creating the request pushes this commit to a new branch."
                  : "Review the public text and destination. Nothing is sent until you confirm."}
            </DialogDescription>
          </DialogHeader>
          {shown ? (
            <PublicationReview
              publication={shown}
              repository={repository}
              confirmable={valid}
              // Finishing a request changes nothing on the branch, so it needs no new changes.
              blocked={shown.phase === "ready" ? disabled : !draft.publishable || busy}
              pending={mutation.isPending}
              onEdit={!active && !recovery && hasChanges ? () => setEditing(shown.id) : undefined}
              onAction={mutation.mutate}
            />
          ) : (
            <PublishForm
              key={current?.id}
              draft={draft}
              valid={valid}
              offer={offer}
              submitLabel={verb.label}
              busy={busy}
              hasChanges={hasChanges}
              disabled={disabled}
              pending={mutation.isPending}
              onPrepare={mutation.mutate}
            />
          )}
          {mutation.error && (
            <p role="alert" className="text-negative">
              {errorMessage(mutation.error)}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

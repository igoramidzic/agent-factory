import type {
  Draft,
  Publication,
  PublicationAction,
  PublicationEvidence,
  PublicationOffer,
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
  PencilIcon,
} from "lucide-react";
import { useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const status: Record<Publication["phase"], string> = {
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
export function publishing(a?: Publication) {
  return (
    !!a &&
    ["preparing", "queued", "pushing", "pushed", "creating", "finishing", "reconciling"].includes(
      a.phase,
    )
  );
}
export function PublicationChecks({
  evidence: e,
}: {
  evidence: Pick<PublicationEvidence, "checks" | "reviewer" | "review" | "findings">;
}) {
  return (
    <section className="grid gap-1 border-y py-3">
      <strong>Required checks</strong>
      {e.checks.map((c, i) => (
        <div key={i} className="flex flex-wrap justify-between gap-x-2">
          <code>{c.command}</code>
          <span>
            Base {c.base}
            {c.baseCount !== undefined && " (" + c.baseCount + ")"} · Draft {c.outcome}
            {c.count !== undefined && " (" + c.count + ")"}
          </span>
        </div>
      ))}
      <p className="mt-1 font-medium">Independent review · {e.review}</p>
      <p className="text-muted-foreground">{e.reviewer}</p>
      {e.findings.map((f, i) => (
        <p key={i}>{f}</p>
      ))}
    </section>
  );
}

function Preview({ action: a }: { action: Publication }) {
  const e = a.evidence!;
  return (
    <div className="grid min-w-0 gap-3">
      <section>
        <strong>
          {a.base.provider} · {e.account}
        </strong>
        <p>{a.repository}</p>
        <p className="mt-2">
          Source · {a.branch} · {a.sourceHead ?? "must be absent"}
        </p>
        <p>
          Target · {a.target} · {a.targetHead}
        </p>
        <p>Parent · {a.base.sha}</p>
        <p>Commit · {a.commit}</p>
        <p>Author · {e.identity}</p>
        <details className="mt-1 text-muted-foreground">
          <summary className="cursor-pointer">Draft {a.revision.slice(0, 8)} · identifiers</summary>
          <p>Chat and draft · {a.taskId}</p>
          <p>Revision · {a.revision}</p>
          <p>Digest · {a.digest}</p>
          <p>Tree · {e.tree}</p>
          <p>Requester · {a.actor}</p>
          <p>{new Date(a.updatedAt).toLocaleString()}</p>
        </details>
      </section>
      <PublicationChecks evidence={e} />
      <section>
        <strong>Commit message</strong>
        <pre className="mt-1 whitespace-pre-wrap">{a.message}</pre>
        {a.request && (
          <>
            <strong className="mt-3 block">
              Draft {a.base.provider === "github" ? "pull" : "merge"} request
            </strong>
            <p>{a.request.title}</p>
            <pre className="mt-1 whitespace-pre-wrap">{a.request.body}</pre>
          </>
        )}
        {a.link && (
          <a target="_blank" rel="noreferrer" className="mt-2 block underline" href={a.link.url}>
            Open request #{a.link.number}
          </a>
        )}
      </section>
      <section className="min-w-0">
        <strong>Complete diff</strong>
        <pre
          tabIndex={0}
          aria-label="Complete diff"
          className="mt-1 max-h-64 overflow-auto bg-muted p-3 text-xs"
        >
          {e.diff}
        </pre>
      </section>
    </div>
  );
}

function Confirm({
  a,
  onConfirm,
  disabled,
}: {
  a: Publication;
  onConfirm: () => void;
  disabled: boolean;
}) {
  const [checked, setChecked] = useState(false);
  const finish = a.phase === "missing";
  return (
    <div className="grid gap-3">
      <label className="flex items-start gap-2">
        <input
          className="mt-0.5"
          type="checkbox"
          checked={checked}
          onChange={(event) => setChecked(event.target.checked)}
        />
        <span>
          {finish
            ? "Create only the missing draft request. The branch is already public."
            : a.request
              ? "Push this commit and open this draft request."
              : a.link
                ? "Push this commit to the linked request. Its description stays unchanged."
                : "Push this commit to the branch only."}{" "}
          The host may run CI or notify subscribers.
        </span>
      </label>
      <Button disabled={disabled || !checked} onClick={onConfirm}>
        {finish ? "Finish draft request" : "Confirm publication"}
      </Button>
    </div>
  );
}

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
    ? { label: "Create PR", hint: "Open a draft pull request" }
    : { label: "Create MR", hint: "Open a draft merge request" };
}

/** The agent's offer, while it still describes the saved draft exactly. */
export function currentOffer(draft: Draft, offer: PublicationOffer | undefined) {
  const saved = draft.current;
  const same =
    !!offer &&
    !!saved &&
    !draft.partial &&
    saved.id === offer.revision &&
    saved.digest === offer.digest;
  return same ? offer : undefined;
}

/**
 * Publishes the draft. With public text the agent drafted, one click starts the checks and
 * independent review; otherwise it opens the form to write the text. Either way nothing is
 * pushed until the requester confirms. The arrow beside it edits the text before checking.
 */
export function PublishButton({
  draft,
  busy,
  hasChanges,
  offer,
  onViewChanges,
  variant = "outline",
}: {
  draft: Draft;
  busy: boolean;
  hasChanges: boolean;
  /** Public text the agent drafted when it judged the work ready. */
  offer?: PublicationOffer | undefined;
  onViewChanges?: () => void;
  /** Filled where it is the next step, quieter in the details. */
  variant?: "default" | "outline" | "secondary";
}) {
  const { client } = useSession();
  const cache = useQueryClient();
  const { id, base, current, published } = draft;
  const a = draft.publication;
  const active = publishing(a);
  const recovery = a?.phase === "missing" || a?.phase === "uncertain";
  const [editing, setEditing] = useState<string>();
  // While a one-click publication starts, the dialog shows that instead of the form.
  const [starting, setStarting] = useState(false);
  const [suggestedBranch] = useState(() => "agent-factory/" + crypto.randomUUID().slice(0, 12));
  const [open, setOpen] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: PublicationAction) => client.publication(id, input),
    onSuccess: () => setEditing(undefined),
    onError: () => setStarting(false),
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["task-changes", id] }),
        cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
      ]);
    },
  });
  if (!draft.publishable && !a) return null;
  const drafted = currentOffer(draft, offer);
  const valid =
    !!current && current.id === a?.revision && current.digest === a?.digest && !draft.partial;
  const show =
    !!a &&
    (active ||
      recovery ||
      (!hasChanges && a.phase === "published") ||
      (valid && editing !== a.id && a.phase !== "stopped"));
  const disabled =
    mutation.isPending ||
    busy ||
    !draft.publishable ||
    !hasChanges ||
    !!draft.partial ||
    base.sha !== draft.headSha;
  const request = !published && base.provider !== "git";
  const verb = publishVerb(draft);
  const label = !show
    ? verb.label
    : recovery
      ? "Recovery"
      : active
        ? a.phase === "preparing"
          ? "Checking"
          : "Publishing"
        : a.phase === "ready"
          ? "Confirm"
          : a.phase === "published" && !hasChanges
            ? "Published"
            : a.phase === "blocked"
              ? "Blocked"
              : verb.label;
  // The text to start from: this publication's own, else the agent's, else any earlier one.
  const text =
    valid && a
      ? {
          message: a.message.split("\n")[0],
          title: a.request?.title.replace(/^Draft: /, ""),
          body: a.request?.body.split("\n\n<!-- publication ")[0],
        }
      : drafted
        ? { message: drafted.message, ...drafted.request }
        : {
            message: "",
            title: a?.request?.title.replace(/^Draft: /, ""),
            body: a?.request?.body.split("\n\n<!-- publication ")[0],
          };
  const openDialog = (form: boolean) => {
    mutation.reset();
    setStarting(false);
    setEditing(form && a ? a.id : undefined);
    setOpen(true);
  };
  const publish = () => {
    if (show || disabled || !current || !drafted) return openDialog(false);
    setEditing(undefined);
    setStarting(true);
    setOpen(true);
    mutation.mutate({
      action: "prepare",
      requestId: crypto.randomUUID(),
      revision: current.id,
      branch: published?.branch ?? suggestedBranch,
      message: drafted.message,
      ...(request && { request: drafted.request }),
    });
  };
  const event = (action: "stop" | "reconcile") =>
    mutation.mutate({ action, id: a!.id, requestId: crypto.randomUUID() });
  const Icon =
    label === "Published"
      ? CheckIcon
      : show
        ? ArrowUpFromLineIcon
        : published
          ? GitCommitHorizontalIcon
          : GitPullRequestCreateArrowIcon;
  // In the details everything stays muted until pointed at.
  const quiet = variant === "secondary" && "text-muted-foreground hover:text-foreground";
  return (
    <>
      <div className="inline-flex shrink-0">
        <Button
          type="button"
          variant={variant}
          size="sm"
          title={show ? status[a.phase] : verb.hint}
          onClick={publish}
          className={cn(quiet)}
        >
          {(variant !== "secondary" || show) && <Icon data-icon="inline-start" />}
          {label}
        </Button>
        {!show && (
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
                  variant === "outline"
                    ? "-ml-px"
                    : variant === "secondary"
                      ? "border-l-foreground/10"
                      : "border-l-primary-foreground/25",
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
      <Dialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) return;
          setEditing(undefined);
          setStarting(false);
          mutation.reset();
        }}
      >
        <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto wrap-anywhere sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {show
                ? status[a.phase]
                : starting && mutation.isPending
                  ? "Starting checks…"
                  : "Publish draft"}
            </DialogTitle>
            <DialogDescription>
              {show
                ? a.pushed
                  ? "The branch has been pushed."
                  : active
                    ? "You can close this window and return here."
                    : a.phase === "uncertain"
                      ? "A write may have reached the host."
                      : "Nothing has been published from this preview."
                : starting && mutation.isPending
                  ? "Checks and an independent review run before anything is published."
                  : "Review the public text and destination. Nothing is sent until you confirm."}
            </DialogDescription>
          </DialogHeader>
          {show ? (
            <>
              {a.issue && (
                <p role="alert" className="text-warning">
                  {a.issue}
                </p>
              )}
              {active && (
                <Button
                  variant="outline"
                  disabled={mutation.isPending}
                  onClick={() => event("stop")}
                >
                  Stop publication
                </Button>
              )}
              {a.evidence && <Preview action={a} />}
              {recovery && (
                <Button
                  variant="outline"
                  disabled={mutation.isPending}
                  onClick={() => event("reconcile")}
                >
                  Check remote again
                </Button>
              )}
              {!active && !recovery && hasChanges && (
                <Button variant="outline" onClick={() => setEditing(a.id)}>
                  Edit public text and recheck
                </Button>
              )}
              {(a.phase === "ready" || a.phase === "missing") && valid && (
                <Confirm
                  key={a.id + a.phase}
                  a={a}
                  disabled={
                    !draft.publishable ||
                    busy ||
                    mutation.isPending ||
                    (a.phase === "ready" && disabled)
                  }
                  onConfirm={() =>
                    mutation.mutate({
                      action: a.phase === "ready" ? "confirm" : "finish",
                      id: a.id,
                      approval: a.approval!,
                      requestId: crypto.randomUUID(),
                    })
                  }
                />
              )}
              {a.phase === "ready" && (
                <Button variant="ghost" disabled={mutation.isPending} onClick={() => event("stop")}>
                  Cancel preview
                </Button>
              )}
            </>
          ) : starting && mutation.isPending ? (
            <p role="status">Submitting…</p>
          ) : (
            <form
              key={current?.id}
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!current || disabled) return;
                const data = new FormData(event.currentTarget);
                const field = (key: string) => {
                  const value = data.get(key);
                  return typeof value === "string" ? value.trim() : "";
                };
                mutation.mutate({
                  action: "prepare",
                  requestId: crypto.randomUUID(),
                  revision: current.id,
                  branch: published?.branch ?? field("branch"),
                  message: field("message"),
                  ...(request && { request: { title: field("title"), body: field("body") } }),
                });
              }}
            >
              <p>
                {base.provider} · {published?.target ?? base.ref} · {base.sha.slice(0, 12)}
              </p>
              <label>
                Source branch
                <Input
                  name="branch"
                  readOnly={!!published}
                  required
                  maxLength={250}
                  defaultValue={published?.branch ?? a?.branch ?? suggestedBranch}
                />
              </label>
              <label>
                Commit message
                <Input name="message" required maxLength={180} defaultValue={text.message} />
              </label>
              {request ? (
                <>
                  <label>
                    Draft {base.provider === "github" ? "pull" : "merge"} request title
                    <Input name="title" required maxLength={180} defaultValue={text.title} />
                  </label>
                  <label>
                    Public description
                    <Textarea name="body" required maxLength={8000} defaultValue={text.body} />
                  </label>
                </>
              ) : (
                <p>
                  {published?.link
                    ? "Update the linked request with a new commit."
                    : "Only the branch will be pushed."}
                </p>
              )}
              {disabled && (
                <p role="status">
                  {mutation.isPending
                    ? "Submitting…"
                    : busy
                      ? "Wait for the current turn to finish."
                      : draft.partial
                        ? "Resolve partial work in Changes first."
                        : !hasChanges
                          ? "No unpublished changes."
                          : !draft.publishable
                            ? "Publication is disabled."
                            : "The pinned branch moved or is unavailable."}
                </p>
              )}
              <Button disabled={disabled} type="submit">
                Run checks and review
              </Button>
            </form>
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

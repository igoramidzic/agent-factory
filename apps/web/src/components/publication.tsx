import type {
  ChatRepository,
  Draft,
  PublicationAction,
  PublicationEvidence,
  PublicationOffer,
  ShownPublication,
} from "@af/core/api-contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { useEffect, useRef, useState } from "react";
import { NextStep } from "@/components/chat-draft";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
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
import { publishing, status } from "./publication-step";
import { errorMessage, formatDuration } from "@/lib/format";
import { publicationPrompts } from "@/lib/activity";
import { taskChangesKey } from "@/hooks/use-changes";
import { useSession } from "@/lib/session";

export { publishing } from "./publication-step";

export function PublicationChecks({
  evidence: e,
}: {
  evidence: Pick<PublicationEvidence, "checks" | "chatChecks" | "reviewer" | "review" | "findings">;
}) {
  if (e.chatChecks)
    return (
      <section className="grid gap-1 border-y py-3">
        <strong>Checks from this chat</strong>
        {!e.chatChecks.length && <p>No chat checks for this revision.</p>}
        {e.chatChecks.map((check, i) => (
          <div key={i} className="flex flex-wrap justify-between gap-x-2">
            <code>
              {check.cwd !== "." && check.cwd + " · "}
              {check.command}
            </code>
            <span className={check.failure || check.exitCode !== 0 ? "text-warning" : undefined}>
              {check.failure ?? (check.exitCode === null ? "Unknown" : "Exit " + check.exitCode)}
            </span>
          </div>
        ))}
        <p className="text-muted-foreground">
          Repository CI can run additional checks after you push.
        </p>
      </section>
    );
  return (
    <section className="grid gap-1 border-y py-3">
      <strong>Required checks</strong>
      {e.checks.map((c, i) => (
        <div key={i} className="flex flex-wrap justify-between gap-x-2">
          <code>{c.command}</code>
          <span>
            {c.outcome === "baseline" ? (
              "Failed on both the base and draft"
            ) : c.outcome === "infrastructure" ? (
              c.base === "infrastructure" ? (
                "Infrastructure problem on the base. Draft result unverified."
              ) : (
                "Infrastructure problem on the draft"
              )
            ) : c.outcome === "regression" ? (
              "Passed on the base, failed on the draft"
            ) : (
              <>
                Base {c.base}
                {c.baseCount !== undefined && " (" + c.baseCount + ")"} · Draft {c.outcome}
                {c.count !== undefined && " (" + c.count + ")"}
              </>
            )}
          </span>
        </div>
      ))}
      <p className="mt-1 font-medium">Independent review · {e.review}</p>
      {e.review !== "skipped" && <p className="text-muted-foreground">{e.reviewer}</p>}
      {e.findings.map((f, i) => (
        <p key={i}>{f}</p>
      ))}
    </section>
  );
}

function Preview({ action: a }: { action: ShownPublication }) {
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
              {a.base.provider === "github" ? "Pull" : "Merge"} request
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
  a: ShownPublication;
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
            ? "Create only the missing request. The branch is already public."
            : a.request
              ? "Push this commit and open this request."
              : a.link
                ? "Push this commit to the linked request. Its description stays unchanged."
                : "Push this commit to the branch only."}{" "}
          The host may run CI or notify subscribers.
        </span>
      </label>
      <Button disabled={disabled || !checked} onClick={onConfirm}>
        {finish ? "Finish request" : "Confirm publication"}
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
    ? { label: "Create PR", hint: "Open a pull request" }
    : { label: "Create MR", hint: "Open a merge request" };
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

/** What the person asks the agent when they choose to publish. The push needs no other yes. */
const publishPrompt = ({ published, base }: Pick<Draft, "base" | "published">) =>
  publicationPrompts[published ? "commit" : base.provider];

/**
 * The next step under the latest answer. Its button sends the agent a message, as if the person
 * had typed it, and never opens anything. A push whose result is not known is looked up again.
 */
export function PublishSuggestion({
  draft,
  busy,
  sending = false,
  onDismiss,
  onPrompt,
}: {
  draft: Draft;
  busy: boolean;
  /** Its message is on its way. The branch is looked up on the code host first. */
  sending?: boolean;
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
        cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
      ]),
  });
  const unknown = a?.phase === "missing" || a?.phase === "uncertain" ? a : undefined;
  const blocked = a?.phase === "blocked" && a.revision === current?.id ? a : undefined;
  const verb = publishVerb(draft);
  const shortcut = !unknown && !busy;
  useEffect(() => {
    if (!shortcut) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      const target = event.target;
      if (
        target !== document.body &&
        target !== primary.current &&
        !(
          target instanceof HTMLTextAreaElement &&
          !target.value &&
          target.closest('[data-slot="task-composer"]')
        )
      )
        return;
      event.preventDefault();
      primary.current?.click();
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [shortcut]);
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
          {blocked?.evidence && (
            <>
              <PublicationChecks evidence={blocked.evidence} />
              <p className="text-xs text-muted-foreground">
                {!blocked.evidence.chatChecks && (
                  <>Checks took {formatDuration(blocked.evidence.timing.verify)} · </>
                )}
                Nothing was pushed
              </p>
            </>
          )}
        </div>
      )}
      <NextStep
        onDismiss={unknown ? undefined : onDismiss}
        dismissLabel="Dismiss publication suggestion"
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
                {verb.label}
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
            title={`${verb.hint} (${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵"})`}
            onClick={() => onPrompt(publishPrompt(draft), current!.id)}
          >
            {sending && <LoaderIcon className="animate-spin" />}
            {verb.label === "Commit" ? "Commit and push" : verb.label}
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
  /** Whose draft it is, unless it is the working repository's. */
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
  const { id, base, current, published } = draft;
  const a = draft.publication;
  const active = publishing(a);
  const recovery = a?.phase === "missing" || a?.phase === "uncertain";
  const [editing, setEditing] = useState<string>();
  const [suggestedBranch] = useState(() => "agent-factory/" + crypto.randomUUID().slice(0, 12));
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
        cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
      ]);
    },
  });
  // A chat holds what it prepared without the diff. It is read before anyone confirms it.
  const exact = useQuery({
    queryKey: taskChangesKey(id, repository),
    queryFn: () => (repository ? client.taskChanges(id, repository) : client.taskChanges(id)),
    enabled: open && a?.evidence?.diff === null,
  });
  const read = exact.data?.draft?.publication;
  const preview = a?.evidence?.diff ? a : read?.id === a?.id && read?.evidence?.diff ? read : null;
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
    mutation.isPending || busy || !draft.publishable || !hasChanges || !!draft.partial;
  if (!draft.publishable && !a) return null;
  const request = !published && base.provider !== "git";
  const verb = publishVerb(draft);
  const label = !show
    ? verb.label
    : recovery
      ? "Recovery"
      : active
        ? a.phase === "preparing"
          ? "Details"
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
    setEditing(form && a ? a.id : undefined);
    setOpen(true);
  };
  const publish = () => {
    if (show) openDialog(false);
    else if (current) onPrompt(publishPrompt(draft), current.id);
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
      <div className="inline-flex shrink-0 items-center">
        <Button
          type="button"
          disabled={mutation.isPending || (!show && disabled)}
          variant={variant}
          size="sm"
          title={show ? status[a.phase] : verb.hint}
          onClick={publish}
          className={cn(quiet)}
        >
          {(variant !== "secondary" || show) && <Icon data-icon="inline-start" />}
          {mutation.isPending && !show ? "Preparing…" : label}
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
            <DialogTitle>{show ? status[a.phase] : "Publish draft"}</DialogTitle>
            <DialogDescription>
              {show
                ? a.pushed
                  ? "The branch has been pushed."
                  : active
                    ? "You can close this window and return here."
                    : a.phase === "uncertain"
                      ? "A write may have reached the host."
                      : "Nothing has been published from this preview."
                : request
                  ? "Creating the request pushes this commit to a new branch."
                  : "Review the public text and destination. Nothing is sent until you confirm."}
            </DialogDescription>
          </DialogHeader>
          {show ? (
            <>
              {(a.issue || a.evidence) && (
                <DialogBody>
                  {a.issue && (
                    <p role="alert" className="text-warning">
                      {a.issue}
                    </p>
                  )}
                  {preview ? (
                    <Preview action={preview} />
                  ) : (
                    a.evidence &&
                    (exact.error ? (
                      <p role="alert" className="text-negative">
                        {errorMessage(exact.error)}
                      </p>
                    ) : (
                      <p role="status" className="text-muted-foreground">
                        Loading the diff…
                      </p>
                    ))
                  )}
                </DialogBody>
              )}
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
                  Edit public text
                </Button>
              )}
              {(a.phase === "ready" || a.phase === "missing") && valid && (
                <Confirm
                  key={a.id + a.phase}
                  a={a}
                  disabled={
                    !draft.publishable ||
                    (!!a.evidence && !preview) ||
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
          ) : (
            <form
              key={current?.id}
              className="contents"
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
                  ...(request && {
                    createRequest: true as const,
                    request: { title: field("title"), body: field("body") },
                  }),
                });
              }}
            >
              <DialogBody className="gap-3">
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
                      {base.provider === "github" ? "Pull" : "Merge"} request title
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
              </DialogBody>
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
                          : "Publication is disabled."}
                </p>
              )}
              <Button disabled={disabled} type="submit">
                {base.provider === "git"
                  ? "Preview push"
                  : request
                    ? verb.label
                    : "Prepare preview"}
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

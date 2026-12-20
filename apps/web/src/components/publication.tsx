import type {
  Draft,
  Publication,
  PublicationAction,
  PublicationEvidence,
} from "@af/core/api-contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpFromLineIcon, CheckIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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

export function PublicationButton({
  draft,
  busy,
  hasChanges,
}: {
  draft: Draft;
  busy: boolean;
  hasChanges: boolean;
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
    mutationFn: (input: PublicationAction) => client.publication(id, input),
    onSuccess: () => setEditing(undefined),
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["task-changes", id] }),
        cache.invalidateQueries({ queryKey: ["tasks", "detail", id] }),
      ]);
    },
  });
  if (!draft.publishable && !a) return null;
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
  const label = recovery
    ? "Recovery"
    : active
      ? a?.phase === "preparing"
        ? "Checking"
        : "Publishing"
      : a?.phase === "published" && !hasChanges
        ? "Published"
        : "Publish";
  const event = (action: "stop" | "reconcile") =>
    mutation.mutate({ action, id: a!.id, requestId: crypto.randomUUID() });
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setEditing(undefined);
        mutation.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={label} title={label}>
          {label === "Published" ? <CheckIcon /> : <ArrowUpFromLineIcon />}
          <span className="max-sm:sr-only">{label}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto wrap-anywhere sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{show ? status[a.phase] : "Publish a private draft"}</DialogTitle>
          <DialogDescription>
            {show
              ? a.pushed
                ? "The branch has been pushed."
                : active
                  ? "You can close this window and return here."
                  : a.phase === "uncertain"
                    ? "A write may have reached the host."
                    : "Nothing has been published from this preview."
              : "Review the public text and destination. Checks and review run privately."}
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
              <Button variant="outline" disabled={mutation.isPending} onClick={() => event("stop")}>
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
              <Input
                name="message"
                required
                maxLength={180}
                defaultValue={valid ? a?.message.split("\n")[0] : ""}
              />
            </label>
            {request ? (
              <>
                <label>
                  Draft {base.provider === "github" ? "pull" : "merge"} request title
                  <Input
                    name="title"
                    required
                    maxLength={180}
                    defaultValue={a?.request?.title.replace(/^Draft: /, "")}
                  />
                </label>
                <label>
                  Public description
                  <Textarea
                    name="body"
                    required
                    maxLength={8000}
                    defaultValue={a?.request?.body.split("\n\n<!-- publication ")[0]}
                  />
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
  );
}

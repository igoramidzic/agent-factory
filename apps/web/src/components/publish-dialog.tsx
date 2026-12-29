/** What the publish button opens: a prepared publication to confirm, or the form for one. */

import type {
  ChatRepository,
  Draft,
  PublicationAction,
  PublicationEvidence,
  PublicationOffer,
  ShownPublication,
} from "@af/core/api-contract";
import { useQuery } from "@tanstack/react-query";
import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button";
import { DialogBody } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { currentOffer } from "@/lib/offers";
import { taskChangesKey } from "@/hooks/use-changes";
import { useSession } from "@/lib/session";

export function PublicationChecks({
  checks,
}: {
  checks: NonNullable<PublicationEvidence["chatChecks"]>;
}) {
  return (
    <section className="grid gap-1 border-y py-3">
      <strong>Checks from this chat</strong>
      {!checks.length && <p>No chat checks for this revision.</p>}
      {checks.map((check, i) => (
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
      {e.chatChecks && <PublicationChecks checks={e.chatChecks} />}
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

/** Its diff. A chat holds what it prepared without it, so it is read before anyone confirms. */
function Evidence({
  publication: a,
  error,
}: {
  publication: ShownPublication;
  error: Error | null;
}) {
  if (a.evidence?.diff) return <Preview action={a} />;
  if (error)
    return (
      <p role="alert" className="text-negative">
        {errorMessage(error)}
      </p>
    );
  return (
    <p role="status" className="text-muted-foreground">
      Loading the diff…
    </p>
  );
}

/** A publication as it was prepared, with what can still be done about it. */
export function PublicationReview({
  publication,
  repository,
  confirmable,
  blocked,
  pending,
  onEdit,
  onAction,
}: {
  publication: ShownPublication;
  repository: ChatRepository | undefined;
  confirmable: boolean;
  blocked: boolean;
  pending: boolean;
  onEdit: (() => void) | undefined;
  onAction: (input: PublicationAction) => void;
}) {
  const { client } = useSession();
  const { id, taskId, phase, issue, evidence, approval } = publication;
  const exact = useQuery({
    queryKey: taskChangesKey(taskId, repository),
    queryFn: () =>
      repository ? client.taskChanges(taskId, repository) : client.taskChanges(taskId),
    enabled: evidence?.diff === null,
  });
  const read = exact.data?.draft?.publication;
  const whole = !evidence?.diff && read?.id === id && read.evidence?.diff ? read : publication;
  const requestId = () => crypto.randomUUID();
  return (
    <>
      {(issue || evidence) && (
        <DialogBody>
          {issue && (
            <p role="alert" className="text-warning">
              {issue}
            </p>
          )}
          {evidence && <Evidence publication={whole} error={exact.error} />}
        </DialogBody>
      )}
      {(phase === "missing" || phase === "uncertain") && (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => onAction({ action: "reconcile", id, requestId: requestId() })}
        >
          Check remote again
        </Button>
      )}
      {onEdit && (
        <Button variant="outline" onClick={onEdit}>
          Edit public text
        </Button>
      )}
      {(phase === "ready" || phase === "missing") && confirmable && (
        <Confirm
          key={id + phase}
          a={publication}
          disabled={blocked || pending || (!!evidence && !whole.evidence?.diff)}
          onConfirm={() =>
            onAction({
              action: phase === "ready" ? "confirm" : "finish",
              id,
              approval: approval!,
              requestId: requestId(),
            })
          }
        />
      )}
      {phase === "ready" && (
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => onAction({ action: "stop", id, requestId: requestId() })}
        >
          Cancel preview
        </Button>
      )}
    </>
  );
}

/** The text to start from: this publication's own, else the agent's, else any earlier one. */
function startingText(draft: Draft, valid: boolean, offer: PublicationOffer | undefined) {
  const { publication } = draft;
  const drafted = currentOffer(draft, offer);
  if (drafted && !valid) return { message: drafted.message, ...drafted.request };
  return {
    message: valid ? publication?.message.split("\n")[0] : "",
    title: publication?.request?.title.replace(/^Draft: /, ""),
    body: publication?.request?.body.split("\n\n<!-- publication ")[0],
  };
}

/** The exact public text, by hand. */
export function PublishForm({
  draft,
  valid,
  offer,
  submitLabel,
  busy,
  hasChanges,
  disabled,
  pending,
  onPrepare,
}: {
  draft: Draft;
  /** What was prepared last is of the draft as it is now. */
  valid: boolean;
  offer: PublicationOffer | undefined;
  submitLabel: string;
  busy: boolean;
  hasChanges: boolean;
  disabled: boolean;
  pending: boolean;
  onPrepare: (input: PublicationAction) => void;
}) {
  const { base, current, published, publication } = draft;
  const [suggestedBranch] = useState(() => "agent-factory/" + crypto.randomUUID().slice(0, 12));
  const request = !published && base.provider !== "git";
  const text = startingText(draft, valid, offer);
  function whyDisabled() {
    if (pending) return "Submitting…";
    if (busy) return "Wait for the current turn to finish.";
    if (draft.partial) return "Resolve partial work in Changes first.";
    return hasChanges ? "Publication is disabled." : "No unpublished changes.";
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || disabled) return;
    const data = new FormData(event.currentTarget);
    const field = (key: string) => {
      const value = data.get(key);
      return typeof value === "string" ? value.trim() : "";
    };
    onPrepare({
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
  }
  return (
    <form className="contents" onSubmit={submit}>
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
            defaultValue={published?.branch ?? publication?.branch ?? suggestedBranch}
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
      {disabled && <p role="status">{whyDisabled()}</p>}
      <Button disabled={disabled} type="submit">
        {base.provider === "git" ? "Preview push" : request ? submitLabel : "Prepare preview"}
      </Button>
    </form>
  );
}

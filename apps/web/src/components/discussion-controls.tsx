import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import {
  sameReviewPin,
  type DiscussionAction,
  type DiscussionPage,
  type DiscussionReceipt,
  type ReviewDetail,
  type ReviewPin,
} from "@af/core/api-contract";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";

type Draft = {
  action: DiscussionReceipt["action"];
  pin: ReviewPin;
  version: string;
  body: string;
};
type Props = {
  actor: NonNullable<ReviewDetail["discussionActions"]>;
  thread: DiscussionPage["threads"][number];
  pin: ReviewPin;
  send: AgentFactoryClient["discussionAction"];
  refresh: () => void;
  clear: () => void;
};

// Keep unsent public text local to the identity and the thread. Never
// initialize it from the private review, the coding transcript or a prompt.
export function DiscussionControls({ actor, thread, pin, send, refresh, clear }: Props) {
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState<string>();
  const pending = actor.pending.find((a) => a.thread === thread.id)?.requestId ?? uncertain;
  const { version } = thread;
  const stale = draft && (!sameReviewPin(draft.pin, pin) || draft.version !== version);
  function start(action: Draft["action"]) {
    if (!version) return;
    setMessage("");
    setDraft({ pin, version, action, body: "" });
  }
  async function submit() {
    if (busy || (!pending && (!draft || stale))) return;
    let request: DiscussionAction;
    if (pending)
      request = { action: "check", requestId: pending, project: pin.project, iid: pin.iid };
    else if (draft) {
      const target = {
        pin,
        actor: actor.actor,
        requestId: crypto.randomUUID(),
        thread: { id: thread.id, version: draft.version },
      };
      request =
        draft.action === "reply"
          ? { ...target, action: "reply", body: draft.body.trim() }
          : { ...target, action: draft.action };
    } else return;
    setBusy(true);
    setMessage("");
    try {
      const result = await send(request);
      if (result.status === "uncertain") setUncertain(result.requestId);
      else {
        setUncertain(undefined);
        if (result.status === "confirmed") {
          setDraft(undefined);
          setMessage(
            { reply: "Reply posted.", resolve: "Thread resolved.", reopen: "Thread reopened." }[
              result.action
            ],
          );
        } else setMessage("GitLab rejected the action. Review the thread and your permissions.");
      }
      refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status > 0 && error.status < 500) {
        if (error.code === "discussion_receipt") setUncertain(undefined);
        else if (error.status === 403 || error.status === 404) clear();
        setMessage(errorMessage(error));
      } else setUncertain(request.requestId);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  if (!version && !pending && !draft) return null;
  return (
    <div className="grid min-w-0 gap-2">
      {pending ? (
        <div className="grid justify-items-start gap-1">
          <p role="status">Delivery unknown. Check the discussion before taking another action.</p>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void submit()}>
            Check GitLab again
          </Button>
        </div>
      ) : draft ? (
        <div className="grid min-w-0 gap-2 border bg-muted/30 p-3">
          {draft.action === "reply" ? (
            <label className="grid min-w-0 gap-2">
              Public reply as @{actor.login}
              <Textarea
                autoFocus
                maxLength={4000}
                value={draft.body}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              />
            </label>
          ) : (
            <p>
              {draft.action === "resolve" ? "Resolve" : "Reopen"} this thread in GitLab as @
              {actor.login}?
            </p>
          )}
          {stale && (
            <p role="alert">This discussion changed. Check the new version and start again.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={
                busy || stale || (draft.action === "reply" ? !draft.body.trim() : !actor.canResolve)
              }
              onClick={() => void submit()}
            >
              {busy
                ? "Sending…"
                : draft.action === "reply"
                  ? "Post reply"
                  : "Confirm " + draft.action}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                setMessage("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => start("reply")}>
            Reply
          </Button>
          {actor.canResolve && thread.unresolved !== null && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => start(thread.unresolved ? "resolve" : "reopen")}
            >
              {thread.unresolved ? "Resolve thread" : "Reopen thread"}
            </Button>
          )}
          <span className="text-muted-foreground">GitLab · @{actor.login}</span>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}

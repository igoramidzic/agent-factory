import { ApiError } from "@af/client/browser";
import { sameReviewPin as same } from "@af/core/api-contract";
import type {
  ReviewDetail,
  ReviewDiff,
  ReviewList,
  ReviewQuestion,
  ReviewAnchor,
  DiscussionSelection,
  ReviewPin,
} from "@af/core/api-contract";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  GitPullRequestIcon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { useEffect, useCallback, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Page, PageHeader } from "@/components/layout/page";
import { Row, Rows } from "@/components/layout/rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DiscussionControls } from "@/components/discussion-controls";
import { ReviewFixButton } from "@/components/review-fix";
import { anchorId, jump, ReviewPatch } from "@/components/review-diff";
import { ReviewJobs } from "@/components/review-jobs";
import { useLiveReview } from "@/hooks/use-live-review";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const date = (value: string) => new Date(value).toLocaleString();
const path = ({ project, iid }: { project: number; iid: number }) => `/reviews/${project}/${iid}`;
type Role = "requested" | "authored";
function Refresh({
  refresh,
  loading,
  error,
}: {
  refresh: () => void;
  loading: boolean;
  error: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {error && (
        <span role="alert" className="text-negative">
          {error}
        </span>
      )}
      {loading && (
        <span role="status" className="text-muted-foreground">
          Loading…
        </span>
      )}
      <Button size="sm" variant="outline" onClick={() => refresh()}>
        <RefreshCwIcon />
        Refresh
      </Button>
    </div>
  );
}

function Inbox({ role }: { role: Role }) {
  const { client } = useSession();
  const load = useCallback(
    async (prior: ReviewList | undefined, more: boolean) => {
      const page = await client.reviews(role, more ? (prior?.next ?? 1) : 1);
      const items = new Map(
        [...(more ? (prior?.items ?? []) : []), ...page.items].map((item) => [path(item), item]),
      );
      return { ...page, items: [...items.values()] };
    },
    [client, role],
  );
  const live = useLiveReview(load);
  const { data } = live;
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm">
          {role === "requested" ? "Requested reviews" : "Your merge requests"}
        </strong>
        <Refresh {...live} />
      </div>
      {data && !data.items.length && (
        <p className="py-6 text-sm text-muted-foreground">No open merge requests here.</p>
      )}
      {!!data?.items.length && (
        <Rows label="Merge requests">
          {data.items.map((item) => (
            <Row key={path(item)} className="items-start">
              <GitPullRequestIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 grow space-y-1 wrap-anywhere">
                <Link
                  to={path(item)}
                  className="block text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-1 focus-visible:after:ring-ring"
                >
                  {item.draft && <span className="mr-2 bg-muted px-1.5 py-0.5 text-xs">Draft</span>}
                  {item.title}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {item.slug} !{item.iid} · @{item.author} · Updated {date(item.updated)}
                </p>
              </div>
            </Row>
          ))}
        </Rows>
      )}
      {data?.next && (
        <Button variant="outline" disabled={live.loading} onClick={() => live.refresh(true)}>
          Load more
        </Button>
      )}
    </section>
  );
}

function ReviewListPage() {
  const { client } = useSession();
  const [role, setRole] = useState<Role>("requested");
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const navigate = useNavigate();
  return (
    <Page className="max-w-3xl">
      <PageHeader title="Reviews" description="Inspect GitLab changes and discuss them in chat." />
      <form
        className="flex min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const url = new FormData(event.currentTarget).get("url");
          if (typeof url !== "string") return;
          setOpening(true);
          setError("");
          void client
            .openReview(url)
            .then((key) => navigate(path(key)))
            .catch((reason) => setError(errorMessage(reason)))
            .finally(() => setOpening(false));
        }}
      >
        <Input
          required
          name="url"
          aria-label="GitLab merge request URL"
          placeholder="Paste a GitLab merge request URL"
        />
        <Button disabled={opening}>Open</Button>
      </form>
      {error && (
        <p role="alert" className="text-xs text-negative">
          {error}
        </p>
      )}
      <div className="flex gap-1">
        {(["requested", "authored"] as const).map((value) => (
          <Button
            key={value}
            aria-pressed={role === value}
            variant={role === value ? "secondary" : "ghost"}
            onClick={() => setRole(value)}
          >
            {value === "requested" ? "Needs my review" : "Authored by me"}
          </Button>
        ))}
      </div>
      <Inbox key={role} role={role} />
    </Page>
  );
}

interface View {
  detail: ReviewDetail;
  diff: ReviewDiff | null;
}
const pending = (v: View) => !!v.detail.chat?.turns.some((turn) => turn.pending);
const label = (a: ReviewAnchor) => a.side + " " + a.path + ":" + a.line;
function Anchor({ anchor, diff }: { anchor: ReviewAnchor; diff: ReviewDiff | null }) {
  const placed = diff?.files.some(
    (f) =>
      (anchor.side === "old" ? f.oldPath : f.newPath) === anchor.path &&
      f.lines.some((l) => l[anchor.side] === anchor.line),
  );
  return placed ? (
    <button
      className="wrap-anywhere text-info hover:underline"
      onClick={() => jump(anchorId(anchor))}
    >
      {label(anchor)}
    </button>
  ) : (
    <span>{label(anchor)} · line unavailable</span>
  );
}

function Readiness({ detail: d }: { detail: ReviewDetail }) {
  const a = d.approvals;
  const fields = {
    Pipeline: d.pipeline,
    Merge: d.mergeStatus.replaceAll("_", " "),
    Conflicts: d.conflicts === null ? "Unknown" : d.conflicts ? "Yes" : "No",
    Reviewers: d.reviewers?.map((name) => "@" + name).join(", ") ?? "Unknown",
    Approvals: a
      ? [
          a.approved
            ? "Approved"
            : a.remaining !== null
              ? a.remaining + " remaining"
              : a.approved === false
                ? "Pending"
                : "Unknown",
          ...a.by.map((name) => "@" + name),
        ].join(" · ")
      : "Unavailable",
  };
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3 border-y py-4 text-xs">
      {Object.entries(fields).map(([key, value]) => (
        <div key={key}>
          <dt className="mb-1 text-muted-foreground">{key}</dt>
          <dd className="font-medium">{value || "None"}</dd>
        </div>
      ))}
    </dl>
  );
}
function Discussions({
  view,
  more,
  loading,
  refresh,
  clear,
}: {
  view: View;
  more: () => void;
  loading: boolean;
  refresh: () => void;
  clear: () => void;
}) {
  const { client } = useSession();
  const { discussions, pin, chat, discussionActions } = view.detail;
  const [selection, setSelection] = useState<{ pin: ReviewPin; threads: DiscussionSelection }>();
  const selected = selection?.threads ?? [];
  const canFix = pin?.state === "opened" && chat?.published && chat.fixes;
  const stale =
    selection &&
    (!canFix ||
      !same(selection.pin, pin) ||
      selected.some(
        (chosen) =>
          !discussions.threads.some(
            (t) => t.id === chosen.id && t.version === chosen.version && t.unresolved,
          ),
      ));
  const open = discussions.threads.filter((t) => t.unresolved).length;
  return (
    <section className="grid min-w-0 gap-3 text-xs">
      <h2 className="font-medium">
        Discussions · {open} open{(discussions.next || discussions.partial) && " in loaded threads"}
      </h2>
      {!discussions.threads.length && (
        <p className="text-muted-foreground">No comments on this page.</p>
      )}
      {discussions.partial && <p>Some comments are shortened or omitted.</p>}
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border p-2">
          <span>{selected.length} selected</span>
          {stale ? (
            <span role="alert">
              Selection changed or is no longer loaded. Check the threads and select again.
            </span>
          ) : (
            pin && (
              <ReviewFixButton
                pin={pin}
                chat={chat}
                selection={{ kind: "discussions", threads: selected }}
                clear={clear}
                refresh={refresh}
              />
            )
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelection(undefined)}>
            Clear selection
          </Button>
        </div>
      )}
      {discussions.threads.map((t) => (
        <div
          key={t.id}
          tabIndex={-1}
          id={"thread-" + t.id}
          className="grid min-w-0 gap-3 border-l-2 pl-3 focus:ring-1"
        >
          {canFix &&
            pin &&
            t.unresolved &&
            t.version &&
            !t.notes.some((n) => n.placement === "outdated") && (
              <label className="flex w-fit items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.some((s) => s.id === t.id)}
                  disabled={stale || (selected.length >= 8 && !selected.some((s) => s.id === t.id))}
                  onChange={(e) =>
                    setSelection({
                      pin,
                      threads: e.target.checked
                        ? [...selected, { id: t.id, version: t.version! }]
                        : selected.filter((s) => s.id !== t.id),
                    })
                  }
                />
                Select thread #{t.notes[0]?.id} for a fix
              </label>
            )}
          {t.notes.map((n) => (
            <article
              tabIndex={-1}
              id={"note-" + n.id}
              key={n.id}
              className="grid gap-1 focus:ring-1"
            >
              <p className="text-muted-foreground">
                @{n.author} · {date(n.created)} ·{" "}
                {t.unresolved === null ? "Comment" : t.unresolved ? "Open" : "Resolved"} ·{" "}
                <Link
                  className="text-info hover:underline"
                  to={"?thread=" + encodeURIComponent(t.id)}
                  aria-label={"Link to discussion #" + n.id}
                >
                  #{n.id}
                </Link>
              </p>
              <div>
                {n.anchor && n.placement === "current" ? (
                  <Anchor anchor={n.anchor} diff={view.diff} />
                ) : (
                  <span>
                    {n.placement === "outdated"
                      ? "Outdated · " + (n.anchor ? label(n.anchor) : "")
                      : "Unplaced"}
                  </span>
                )}
              </div>
              <p className="whitespace-pre-wrap leading-relaxed">{n.body}</p>
            </article>
          ))}
          {discussionActions && pin && (
            <DiscussionControls
              key={discussionActions.actor}
              actor={discussionActions}
              thread={t}
              pin={pin}
              send={(input) => client.discussionAction(input)}
              refresh={refresh}
              clear={clear}
            />
          )}
        </div>
      ))}
      {discussions.next &&
        (pin ? (
          <Button disabled={loading} variant="outline" onClick={more}>
            More discussions
          </Button>
        ) : (
          <p>More discussions in GitLab.</p>
        ))}
    </section>
  );
}
function Chat({ view, refresh, clear }: { view: View; refresh: () => void; clear: () => void }) {
  const { client } = useSession();
  const {
    detail: { chat, pin, state },
    diff,
  } = view;
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const retry = useRef<ReviewQuestion | null>(null);
  async function send() {
    if (!pin || sending || !question.trim()) return;
    if (!retry.current || retry.current.question !== question || !same(retry.current.pin, pin)) {
      retry.current = { pin, question, requestId: crypto.randomUUID() };
    }
    setSending(true);
    setError("");
    try {
      await client.askReview(retry.current);
      retry.current = null;
      setQuestion("");
      refresh();
    } catch (reason) {
      setError(errorMessage(reason));
      if (reason instanceof ApiError && [403, 404].includes(reason.status)) clear();
      if (reason instanceof ApiError && [403, 404, 409].includes(reason.status)) refresh();
    } finally {
      setSending(false);
    }
  }
  return (
    <aside className="grid min-w-0 content-start gap-3 border p-4 text-xs">
      <h2 className="text-sm font-semibold">Chat</h2>
      <p className="text-muted-foreground">
        Questions stay in chat. A diagnosis includes selected job evidence.
      </p>
      {chat?.published && (
        <Link className="text-info hover:underline" to={"/c/" + chat.taskId}>
          Return to chat and unpublished work →
        </Link>
      )}
      {chat?.turns.map((t) => {
        const stale =
          t.answer?.stale ||
          !same(pin, t.pin) ||
          (t.job && t.job.pipeline !== view.detail.ci?.pipeline);
        return (
          <article key={t.turn} className="grid gap-2 border-t pt-3">
            <p className="whitespace-pre-wrap font-medium">{t.question}</p>
            <span className="text-muted-foreground">
              {stale && "Historical · "}Version {t.pin.version} · {t.pin.head.slice(0, 12)} →{" "}
              {t.pin.target}
            </span>
            <p className="whitespace-pre-wrap leading-relaxed">
              {t.answer?.text ??
                (t.pending
                  ? "Reading this revision…"
                  : "Review interrupted. Refresh and ask again.")}
            </p>
            {!stale &&
              t.answer?.citations.map((c, i) => (
                <div key={i}>
                  {"job" in c ? (
                    <button
                      className="text-info hover:underline"
                      onClick={() => jump("job-" + c.job)}
                    >
                      Job #{c.job} · line {c.line}
                    </button>
                  ) : "note" in c ? (
                    <button
                      className="text-info hover:underline"
                      onClick={() => jump("note-" + c.note)}
                    >
                      Note #{c.note}
                    </button>
                  ) : (
                    <Anchor anchor={c} diff={diff} />
                  )}
                </div>
              ))}
          </article>
        );
      })}
      {pin && state === "opened" && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Textarea
            value={question}
            maxLength={4000}
            aria-label="Ask in chat"
            placeholder="What could break if we merge this change?"
            onChange={(e) => setQuestion(e.target.value)}
            disabled={sending}
          />
          {error && (
            <p role="alert" className="text-negative">
              {error}
            </p>
          )}
          <Button disabled={sending || chat?.busy || !question.trim()}>
            <SendIcon />
            {chat?.busy ? "Chat in progress" : "Ask in chat"}
          </Button>
        </form>
      )}
    </aside>
  );
}
function Review({ project, iid }: { project: number; iid: number }) {
  const { client } = useSession();
  const [params] = useSearchParams();
  const thread = params.get("thread") ?? undefined;
  const load = useCallback(
    async (prior: View | undefined, more: boolean): Promise<View> => {
      if (more && prior?.detail.pin && prior.detail.discussions.next) {
        const { detail } = prior;
        const page = await client.reviewDiscussions(
          prior.detail.pin,
          prior.detail.discussions.next,
        );
        const unique = new Map(
          [...detail.discussions.threads, ...page.threads].map((t) => [t.id, t]),
        );
        return {
          ...prior,
          detail: {
            ...detail,
            discussions: {
              ...page,
              threads: [...unique.values()],
              partial: page.partial || detail.discussions.partial,
            },
          },
        };
      }
      const detail = await client.reviewDetail({ project, iid, thread });
      const diff = !detail.pin
        ? null
        : prior?.diff && same(prior.detail.pin, detail.pin)
          ? prior.diff
          : await client.reviewDiff(detail.pin);
      return { detail, diff };
    },
    [client, project, iid, thread],
  );
  const live = useLiveReview(load, pending);
  const view = live.data;
  const d = view?.detail;
  const focused = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!thread || !d) focused.current = undefined;
    else if (
      !live.loading &&
      focused.current !== thread &&
      d.discussions.threads.some((t) => t.id === thread)
    ) {
      jump("thread-" + thread);
      focused.current = thread;
    }
  }, [thread, d, live.loading]);
  return (
    <Page className="max-w-7xl gap-4 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link className="flex items-center gap-2 text-xs hover:underline" to="/reviews">
          <ArrowLeftIcon className="size-4" />
          Reviews
        </Link>
        <Refresh {...live} />
      </div>
      {view && d && (
        <>
          <PageHeader
            title={
              <>
                {d.draft && "Draft · "}
                {d.title}
              </>
            }
            description={
              <div className="grid gap-1">
                <span>
                  {d.slug} !{d.iid} · {d.state} · @{d.author}
                </span>
                <code>
                  {d.source} → {d.target} · {d.head?.slice(0, 12) ?? "Head unknown"}
                </code>
                <span>
                  Created {date(d.created)} · Updated {date(d.updated)}
                </span>
              </div>
            }
            actions={
              <Button asChild variant="outline">
                <a href={d.url} rel="noreferrer" target="_blank">
                  Open in GitLab
                  <ArrowUpRightIcon />
                </a>
              </Button>
            }
          />
          <Readiness detail={d} />
          <ReviewJobs detail={d} refresh={live.refresh} clear={live.clear} />
          <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
            <div className="grid min-w-0 content-start gap-5">
              {d.pin && view.diff ? (
                <section className="grid min-w-0 gap-3 text-xs">
                  <h2 className="text-sm font-semibold">GitLab diff · version {d.pin.version}</h2>
                  <details>
                    <summary className="cursor-pointer text-muted-foreground">
                      Revision details
                    </summary>
                    <pre className="mt-1 whitespace-pre-wrap">
                      Base {d.pin.base}
                      {"\n"}Start {d.pin.start}
                      {"\n"}Head {d.pin.head}
                    </pre>
                  </details>
                  {view.diff.partial && <p>Partial diff. Some changes are unavailable here.</p>}
                  <nav aria-label="Changed files" className="grid max-h-40 gap-1 overflow-auto">
                    {view.diff.files.map((f, i) => (
                      <button
                        key={i}
                        className="text-left text-info hover:underline"
                        onClick={() => jump("file-" + i)}
                      >
                        {f.newPath}
                      </button>
                    ))}
                  </nav>
                  {view.diff.files.map((file, i) => (
                    <ReviewPatch key={d.pin!.version + "-" + i} file={file} index={i} />
                  ))}
                </section>
              ) : (
                <p className="text-sm">
                  {d.fork
                    ? "Fork reviews are unsupported. Inspect this change in GitLab."
                    : "The current diff is unavailable or still being prepared. Refresh to try again."}
                </p>
              )}
              <Discussions
                view={view}
                loading={live.loading}
                more={() => live.refresh(true)}
                refresh={live.refresh}
                clear={live.clear}
              />
            </div>
            <div className="row-start-1 min-w-0 xl:sticky xl:top-4 xl:col-start-2 xl:max-h-[90vh] xl:self-start xl:overflow-auto">
              <Chat view={view} refresh={live.refresh} clear={live.clear} />
            </div>
          </div>
        </>
      )}
    </Page>
  );
}
export default function ReviewsPage() {
  const { user, reviewsAvailable } = useSession();
  const { project, iid } = useParams();
  if (!reviewsAvailable)
    return <Page>To use Reviews, sign in with GitLab on a factory with Reviews enabled.</Page>;
  return project ? (
    <Review key={user.id + ":" + project + ":" + iid} project={Number(project)} iid={Number(iid)} />
  ) : (
    <ReviewListPage key={user.id} />
  );
}

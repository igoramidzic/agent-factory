import { ApiError } from "@af/client/browser";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Markdown, MarkdownPreview, commentText } from "@/components/markdown";
import {
  MergeRequestName,
  NEEDS,
  StartButton,
  needSummary,
  useMergeRequestActions,
} from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import {
  kindOf,
  useSuggestionGroups,
  useSuggestions,
  useSuggestionThreads,
  type CommentSuggestion,
} from "@/hooks/use-suggestions";
import { errorMessage, formatAge } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The merge request open beside the list, and where it was in it. */
export interface OpenSuggestion {
  key: string;
  index: number;
}

/** Beside the task list: narrower than a task's changes, which hold code. */
export const SUGGESTION_PANEL_WIDTH = "clamp(24rem, 42cqw, 40rem)";

/** Every unanswered discussion, whole. Until GitLab answers, the line the list already had. */
function Threads({ suggestion }: { suggestion: CommentSuggestion }) {
  const threads = useSuggestionThreads(suggestion);
  const now = useNow(60_000);
  if (threads.data)
    return threads.data.threads.length ? (
      <ol className="grid min-w-0 gap-5">
        {threads.data.threads.map((thread) => (
          <li key={thread.id} className="grid min-w-0 gap-2">
            <p
              className="truncate font-mono text-[0.8125rem] text-muted-foreground"
              title={thread.path ?? undefined}
            >
              {thread.path ? (
                <>
                  <span className="text-foreground">{thread.path}</span>
                  {thread.line !== null && `:${thread.line}`}
                </>
              ) : (
                <span className="font-sans">On the merge request</span>
              )}
            </p>
            <ol className="grid min-w-0 gap-3 border-l-2 pl-3">
              {thread.notes.map((note) => (
                <li key={note.id} className="grid min-w-0 gap-1">
                  <p className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-medium">@{note.author}</span>
                    {note.createdAt && (
                      <time dateTime={note.createdAt} className="shrink-0 text-muted-foreground">
                        {formatAge(note.createdAt, now)}
                      </time>
                    )}
                  </p>
                  <Markdown text={commentText(note.body)} />
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
    ) : (
      <p className="text-muted-foreground">These comments have been answered or resolved.</p>
    );

  const changed = threads.error instanceof ApiError && threads.error.status === 409;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 gap-1 border-l-2 pl-3">
        <span className="font-medium">@{suggestion.author}</span>
        <MarkdownPreview text={suggestion.excerpt} className="wrap-anywhere" />
      </div>
      {threads.error ? (
        <Alert variant="destructive" className="flex items-center justify-between gap-2">
          <AlertDescription>
            {changed
              ? "This feedback has changed on GitLab. The list is being checked again."
              : errorMessage(threads.error)}
          </AlertDescription>
          {!changed && (
            <Button
              variant="outline"
              size="sm"
              disabled={threads.isFetching}
              onClick={() => void threads.refetch()}
            >
              Try again
            </Button>
          )}
        </Alert>
      ) : (
        <p role="status" className="text-muted-foreground">
          Loading the full discussion…
        </p>
      )}
    </div>
  );
}

/**
 * One merge request beside the task list, to be read like a page: what it needs, its
 * review comments in full, and at the bottom the one task to start. Putting it away
 * moves on to the next merge request.
 */
export function SuggestionPanel({
  open,
  onOpen,
}: {
  open: OpenSuggestion | undefined;
  /** `settled`: the list changed under it, which is not a step the person took. */
  onOpen: (open: OpenSuggestion | undefined, settled?: boolean) => void;
}) {
  const groups = useSuggestionGroups();
  // One named in the address is not gone just because the list has yet to arrive.
  const list = useSuggestions();
  const loading = list.data === undefined && !list.error;
  const actions = useMergeRequestActions();
  const at = open ? groups.findIndex((group) => group.key === open.key) : -1;
  const group = groups[at];
  // What it showed stays while it slides away.
  const [last, setLast] = useState(group);
  if (group && group !== last) setLast(group);
  const shown = group ?? last;

  useEffect(() => {
    if (!open || loading || at === open.index) return;
    if (at >= 0) return onOpen({ key: open.key, index: at }, true);
    // Started, dismissed or settled on GitLab: on to what took its place.
    const index = Math.min(open.index, groups.length - 1);
    const next = groups[index];
    onOpen(next && { key: next.key, index }, true);
  }, [open, loading, at, groups, onOpen]);

  const panel = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const key = open?.key;
  useLayoutEffect(() => {
    if (!key) return;
    if (scroller.current) scroller.current.scrollTop = 0;
    panel.current?.focus({ preventScroll: true });
  }, [key]);

  const close = () => {
    onOpen(undefined);
    if (!key) return;
    // Once the list can take the focus again.
    requestAnimationFrame(() => {
      for (const row of document.querySelectorAll<HTMLElement>("[data-suggestion]"))
        if (row.dataset.suggestion === key)
          row.querySelector("button")?.focus({ preventScroll: true });
    });
  };
  const step = (by: number) => {
    const next = groups[at + by];
    if (next) onOpen({ key: next.key, index: at + by });
  };
  // Escape steps back, unless a menu or dialog took it, or someone is writing a task.
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const typing =
      event.target instanceof HTMLTextAreaElement && !panel.current?.contains(event.target);
    if (event.key !== "Escape" || event.defaultPrevented || typing || !open) return;
    event.preventDefault();
    close();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  if (!shown) return null;
  const name = `${shown.project}!${shown.number}`;
  const first = shown.needs[0];
  const comment = shown.needs
    .map(({ suggestion }) => suggestion)
    .find((suggestion): suggestion is CommentSuggestion => "noteId" in suggestion);
  const report = shown.needs.find(({ suggestion }) => kindOf(suggestion) === "security");
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={`Merge request ${name}`}
      className="flex h-full flex-col overflow-hidden border border-input bg-background text-xs outline-none max-lg:border-0"
    >
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-input bg-card px-4 py-2">
        <span className="min-w-0 truncate text-muted-foreground">
          {groups.length > 1 && at >= 0
            ? `Merge request ${at + 1} of ${groups.length}`
            : "Merge request"}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {groups.length > 1 && at >= 0 && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Previous merge request"
                title="Previous merge request"
                disabled={at === 0}
                onClick={() => step(-1)}
              >
                <ChevronUpIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Next merge request"
                title="Next merge request"
                disabled={at === groups.length - 1}
                onClick={() => step(1)}
              >
                <ChevronDownIcon />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close merge request"
            title="Close (Esc)"
            onClick={close}
          >
            <XIcon />
          </Button>
        </div>
      </header>
      <div
        ref={scroller}
        className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto overscroll-contain px-4 py-5"
      >
        <div className="grid min-w-0 gap-1.5">
          <h2 className="text-base font-semibold wrap-anywhere">{shown.title}</h2>
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <MergeRequestName group={shown} />
            {shown.url && (
              <a
                href={shown.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${name} on GitLab`}
                className="inline-flex items-center gap-0.5 hover:text-foreground hover:underline"
              >
                Open in GitLab <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </a>
            )}
            {shown.followUpId && (
              <Link
                to={`/tasks/${shown.followUpId}`}
                className="hover:text-foreground hover:underline"
              >
                Original task
              </Link>
            )}
          </p>
        </div>
        <section aria-labelledby="needs" className="grid min-w-0 gap-2">
          <h3 id="needs" className="font-medium">
            What it needs
          </h3>
          <ol className="grid min-w-0 gap-1.5">
            {shown.needs.map(({ suggestion }) => {
              const { icon: Icon, color, label } = NEEDS[kindOf(suggestion)];
              return (
                <li key={kindOf(suggestion)} className="flex min-w-0 items-start gap-2">
                  <Icon aria-hidden="true" className={cn("mt-0.5 size-3.5 shrink-0", color)} />
                  <span className="min-w-0 wrap-anywhere">
                    <span className="font-medium">{label}.</span> {needSummary(suggestion)}
                  </span>
                </li>
              );
            })}
          </ol>
          {report?.suggestion.url && (
            <a
              href={report.suggestion.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 justify-self-start text-muted-foreground hover:text-foreground hover:underline"
            >
              Open the failed check <ArrowUpRightIcon aria-hidden="true" className="size-3" />
            </a>
          )}
        </section>
        {comment && (
          <section aria-labelledby="comments" className="grid min-w-0 gap-3">
            <h3 id="comments" className="font-medium">
              Comments
            </h3>
            <Threads key={comment.noteId} suggestion={comment} />
          </section>
        )}
      </div>
      {first && (
        <footer className="grid shrink-0 gap-2 border-t border-input bg-card px-4 py-3">
          {actions.start.error && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(actions.start.error)}</AlertDescription>
            </Alert>
          )}
          <p className="text-muted-foreground">
            {NEEDS[kindOf(first.suggestion)].task}
            {shown.needs.length > 1 && " The rest comes back here when that task is done."}
          </p>
          <div className="flex items-center gap-2">
            <StartButton group={shown} actions={actions} variant="default" />
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label={`Dismiss suggestion for ${name}`}
              disabled={actions.starting(shown)}
              onClick={() => actions.dismiss(shown)}
            >
              Dismiss
            </Button>
          </div>
        </footer>
      )}
    </aside>
  );
}

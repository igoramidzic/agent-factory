import { ApiError } from "@af/client/browser";
import { ArrowUpRightIcon, ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Markdown, MarkdownPreview, commentText } from "@/components/markdown";
import {
  IssueActions,
  MergeRequestLink,
  SuggestionBadge,
  TYPES,
  threadCount,
  useSuggestionActions,
} from "@/components/task-suggestions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import {
  kindOf,
  useSuggestionGroups,
  useSuggestionThreads,
  type CommentSuggestion,
} from "@/hooks/use-suggestions";
import { errorMessage, formatAge } from "@/lib/format";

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
      <ol className="grid min-w-0 gap-3">
        {threads.data.threads.map((thread) => (
          <li key={thread.id} className="min-w-0 border bg-card">
            <p
              className="truncate border-b bg-muted/50 px-3 py-1.5 font-mono text-[0.8125rem] text-muted-foreground"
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
            <ol className="divide-y">
              {thread.notes.map((note) => (
                <li key={note.id} className="grid min-w-0 gap-1.5 px-3 py-2.5">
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
      <div className="grid min-w-0 gap-1.5 border bg-card px-3 py-2.5">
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
 * One merge request and everything it needs, beside the task list: its review comments in
 * full, so that deciding what to do with them takes no trip to GitLab. Dismissing the last
 * of what it needs moves on to the next merge request.
 */
export function SuggestionPanel({
  open,
  onOpen,
}: {
  open: OpenSuggestion | undefined;
  onOpen: (open: OpenSuggestion | undefined) => void;
}) {
  const groups = useSuggestionGroups();
  const actions = useSuggestionActions();
  const at = open ? groups.findIndex((group) => group.key === open.key) : -1;
  const group = groups[at];
  // What it showed stays while it slides away.
  const [last, setLast] = useState(group);
  if (group && group !== last) setLast(group);
  const shown = group ?? last;

  useEffect(() => {
    if (!open || at === open.index) return;
    if (at >= 0) return onOpen({ key: open.key, index: at });
    // Started, dismissed or settled on GitLab: on to what took its place.
    const index = Math.min(open.index, groups.length - 1);
    const next = groups[index];
    onOpen(next && { key: next.key, index });
  }, [open, at, groups, onOpen]);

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
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={`Merge request ${shown.project}!${shown.number}`}
      className="flex h-full flex-col overflow-hidden border border-input bg-background text-xs outline-none max-lg:border-0"
    >
      <header className="grid shrink-0 gap-1.5 border-b border-input bg-card px-4 py-2">
        <div className="flex min-h-7 items-center gap-2">
          <MergeRequestLink group={shown} />
          {shown.followUpId && (
            <Link
              to={`/tasks/${shown.followUpId}`}
              className="shrink-0 text-muted-foreground hover:text-foreground hover:underline"
            >
              Original task
            </Link>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {groups.length > 1 && at >= 0 && (
              <>
                <span className="px-1 text-muted-foreground tabular-nums">
                  {at + 1} of {groups.length}
                </span>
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
        </div>
        <h2 className="pb-1 text-sm font-semibold wrap-anywhere">{shown.title}</h2>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
        {shown.issues.map(({ suggestion, index }) => {
          const kind = kindOf(suggestion);
          const comment = "noteId" in suggestion;
          return (
            <section
              key={kind}
              aria-label={TYPES[kind].label}
              className="grid min-w-0 gap-3 px-4 py-4"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <SuggestionBadge kind={kind} />
                  <span className="truncate text-muted-foreground">
                    {comment ? threadCount(suggestion.count) : suggestion.summary}
                  </span>
                </div>
                <IssueActions suggestion={suggestion} index={index} actions={actions} />
              </div>
              <p className="text-muted-foreground">{TYPES[kind].task}</p>
              {comment ? (
                <Threads key={suggestion.noteId} suggestion={suggestion} />
              ) : (
                suggestion.url && (
                  <a
                    href={suggestion.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 justify-self-start underline underline-offset-4"
                  >
                    {kind === "security" ? "Open the failed check" : "Open the merge request"}
                    <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
                  </a>
                )
              )}
            </section>
          );
        })}
        {actions.start.error && (
          <Alert variant="destructive" className="m-4 w-auto">
            <AlertDescription>{errorMessage(actions.start.error)}</AlertDescription>
          </Alert>
        )}
      </div>
    </aside>
  );
}

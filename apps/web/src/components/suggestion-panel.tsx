import { ApiError } from "@af/client/browser";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  FileCodeIcon,
  LoaderIcon,
  MessageSquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Markdown, MarkdownPreview, commentText } from "@/components/markdown";
import {
  MergeRequestName,
  NEEDS,
  needSummary,
  useMergeRequestActions,
} from "@/components/task-suggestions";
import { ModelPicker } from "@/components/model-picker";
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
import { currentChoice, type ModelChoice } from "@/lib/models";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

/** The merge request open beside the list, and where it was in it. */
export interface OpenSuggestion {
  key: string;
  index: number;
}

/** Beside the task list: narrower than a task's changes, which hold code. */
export const SUGGESTION_PANEL_WIDTH = "clamp(24rem, 42cqw, 40rem)";

const HUES = 8;
/** The same person gets the same colour every time, so a thread reads as a conversation. */
function Avatar({ name }: { name: string }) {
  let hash = 0;
  for (const letter of name) hash = (hash * 31 + letter.charCodeAt(0)) % 997;
  const hue = `var(--chart-${(hash % HUES) + 1})`;
  return (
    <span
      aria-hidden="true"
      className="grid size-6 shrink-0 place-items-center text-[0.6875rem] font-semibold uppercase"
      style={{
        color: hue,
        backgroundColor: `color-mix(in oklab, ${hue} 16%, var(--card))`,
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${hue} 35%, transparent)`,
      }}
    >
      {name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1) || "?"}
    </span>
  );
}

/** One comment: who wrote it and when on its own line, then what they wrote. */
function Note({
  author,
  createdAt,
  now,
  reply = false,
  children,
}: {
  author: string;
  createdAt?: string | undefined;
  now: number;
  reply?: boolean;
  children: React.ReactNode;
}) {
  return (
    <li className={cn("flex min-w-0 gap-2.5 px-3 py-3", reply && "bg-muted/40 pl-6")}>
      <Avatar name={author} />
      <div className="grid min-w-0 flex-1 gap-1.5">
        <p className="flex min-h-6 min-w-0 items-center gap-2">
          <span className="truncate font-semibold">{author}</span>
          <span className="shrink-0 text-muted-foreground">
            {reply ? "replied" : "commented"}
            {createdAt && (
              <>
                {" "}
                <time dateTime={createdAt}>{formatAge(createdAt, now)}</time>
              </>
            )}
          </span>
        </p>
        <div className="min-w-0">{children}</div>
      </div>
    </li>
  );
}

/** A discussion as GitLab shows one: where it is, the comment, and the replies under it. */
function Thread({
  path,
  line,
  count,
  children,
}: {
  path: string | null;
  line: number | null;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <li className="min-w-0 border border-input bg-card">
      <p className="flex min-w-0 items-center gap-2 border-b border-input bg-muted px-3 py-1.5 text-muted-foreground">
        {path ? (
          <>
            <FileCodeIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate font-mono text-[0.8125rem]" title={path}>
              <span className="text-foreground">{path}</span>
              {line !== null && `:${line}`}
            </span>
          </>
        ) : (
          <>
            <MessageSquareIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate text-foreground">On the merge request</span>
          </>
        )}
        {count > 1 && (
          <span className="ml-auto shrink-0">
            {count - 1 === 1 ? "1 reply" : `${count - 1} replies`}
          </span>
        )}
      </p>
      <ol className="divide-y divide-border">{children}</ol>
    </li>
  );
}

/** Every unanswered discussion, whole. Until GitLab answers, the line the list already had. */
function Threads({ suggestion }: { suggestion: CommentSuggestion }) {
  const threads = useSuggestionThreads(suggestion);
  const now = useNow(60_000);
  if (threads.data)
    return threads.data.threads.length ? (
      // Faded in: they arrive a moment after the panel, and would otherwise jump into place.
      <ol className="grid min-w-0 animate-reveal gap-3 motion-reduce:animate-none">
        {threads.data.threads.map((thread) => (
          <Thread key={thread.id} path={thread.path} line={thread.line} count={thread.notes.length}>
            {thread.notes.map((note, at) => (
              <Note
                key={note.id}
                author={note.author}
                createdAt={note.createdAt}
                now={now}
                reply={at > 0}
              >
                <Markdown text={commentText(note.body)} />
              </Note>
            ))}
          </Thread>
        ))}
      </ol>
    ) : (
      <p className="text-muted-foreground">These comments have been answered or resolved.</p>
    );

  const changed = threads.error instanceof ApiError && threads.error.status === 409;
  return (
    <div className="grid min-w-0 gap-3">
      <ol className="grid min-w-0">
        <Thread path={null} line={null} count={1}>
          <Note author={suggestion.author} now={now}>
            <MarkdownPreview text={suggestion.excerpt} className="wrap-anywhere" />
          </Note>
        </Thread>
      </ol>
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

  // What is left out of the task, by merge request. Everything is in until unticked.
  const [skipped, setSkipped] = useState<Record<string, readonly string[]>>({});
  const { client } = useSession();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => client.catalog(),
    staleTime: 60_000,
  });
  const [picked, setPicked] = useState<ModelChoice>();

  if (!shown) return null;
  const name = `${shown.project}!${shown.number}`;
  const out = skipped[shown.key] ?? [];
  const chosen = shown.needs
    .map(({ suggestion }) => suggestion)
    .filter((suggestion) => !out.includes(kindOf(suggestion)));
  const first = chosen[0];
  const toggle = (kind: string) =>
    setSkipped((all) => ({
      ...all,
      [shown.key]: out.includes(kind) ? out.filter((other) => other !== kind) : [...out, kind],
    }));
  const models = catalog.data?.taskModels;
  // A task that is continued keeps the model it was started with.
  const choice = models && !shown.followUpId ? currentChoice(models, picked ?? {}) : undefined;
  const pending = actions.starting(shown);
  const doing = chosen.map((suggestion) => NEEDS[kindOf(suggestion)].action);
  const doingAll =
    doing.length > 1 ? `${doing.slice(0, -1).join(", ")} and ${doing.at(-1)!}` : doing[0];
  const comment = shown.needs
    .map(({ suggestion }) => suggestion)
    .find((suggestion): suggestion is CommentSuggestion => "noteId" in suggestion);
  const report = shown.needs.find(({ suggestion }) => kindOf(suggestion) === "security");
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={`Merge request ${name}`}
      // A shade apart from the page, so it reads as a sheet laid beside it.
      className="flex h-full flex-col overflow-hidden border border-input bg-[color-mix(in_oklab,var(--muted)_75%,var(--card))] text-xs shadow-[0_8px_30px_-12px_rgb(0_0_0/0.25)] outline-none max-lg:border-0"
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
          {/* Like the merge box on GitLab: one line for each thing in the way. */}
          <ol className="min-w-0 divide-y divide-border border border-input bg-card">
            {shown.needs.map(({ suggestion }) => {
              const kind = kindOf(suggestion);
              const { icon: Icon, color, label } = NEEDS[kind];
              const included = !out.includes(kind);
              return (
                <li
                  key={kind}
                  className={cn(
                    "flex min-w-0 items-start gap-2.5 px-3 py-2.5 transition-opacity",
                    !included && "opacity-55",
                  )}
                >
                  {/* With one thing to do there is nothing to choose. */}
                  {shown.needs.length > 1 && (
                    <input
                      type="checkbox"
                      id={`need-${kind}`}
                      checked={included}
                      disabled={pending}
                      className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
                      onChange={() => toggle(kind)}
                    />
                  )}
                  <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", color)} />
                  <label
                    htmlFor={`need-${kind}`}
                    className={cn(
                      "grid min-w-0 flex-1 gap-0.5",
                      shown.needs.length > 1 && "cursor-pointer",
                    )}
                  >
                    <span className="font-semibold">{label}</span>
                    <span className="text-muted-foreground wrap-anywhere">
                      {needSummary(suggestion)}
                    </span>
                  </label>
                  {kind === "security" && report?.suggestion.url && (
                    <a
                      href={report.suggestion.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
                    >
                      Open the failed check
                      <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                    </a>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
        {comment && (
          <section aria-labelledby="comments" className="grid min-w-0 gap-3">
            <h3 id="comments" className="flex items-baseline gap-2 font-medium">
              Unresolved threads
              <span className="font-normal text-muted-foreground tabular-nums">
                {comment.count}
              </span>
            </h3>
            <Threads key={comment.noteId} suggestion={comment} />
          </section>
        )}
      </div>
      <footer className="grid shrink-0 gap-2 border-t border-input bg-card px-4 py-3">
        {actions.start.error && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(actions.start.error)}</AlertDescription>
          </Alert>
        )}
        <p className="text-muted-foreground">
          {chosen.length > 1
            ? `One task does all ${chosen.length} on this branch, most urgent first.`
            : first
              ? NEEDS[kindOf(first)].task
              : "Tick what the task should take on."}
          {first &&
            chosen.length < shown.needs.length &&
            " What you left out stays here as a suggestion."}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            size="sm"
            aria-label={
              first ? `Start a task to ${doingAll} on ${name}` : `Start a task on ${name}`
            }
            aria-busy={pending}
            disabled={!first || actions.start.isPending}
            onClick={() =>
              actions.begin(shown, chosen, {
                model: choice?.model,
                // Only the slider offers thinking levels, as in the composer.
                effort: models && models.available.length > 2 ? choice?.effort : undefined,
              })
            }
          >
            {pending ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
            {pending
              ? "Starting…"
              : chosen.length === 1 && first
                ? NEEDS[kindOf(first)].start
                : "Start task"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            aria-label={`Dismiss suggestion for ${name}`}
            disabled={pending}
            onClick={() => actions.dismiss(shown)}
          >
            Dismiss
          </Button>
          <div className="ml-auto flex min-w-0 items-center">
            {models && choice ? (
              <ModelPicker
                models={models}
                value={choice}
                disabled={actions.start.isPending}
                onChange={setPicked}
              />
            ) : (
              shown.followUpId && (
                <span className="text-muted-foreground">Continues the original task</span>
              )
            )}
          </div>
        </div>
      </footer>
    </aside>
  );
}

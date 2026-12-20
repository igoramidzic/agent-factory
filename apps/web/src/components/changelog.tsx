import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BugIcon,
  SparklesIcon,
  Maximize2Icon,
  Minimize2Icon,
  PackageIcon,
  PackageOpenIcon,
  XIcon,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/session";
import { useNewChatPage } from "@/hooks/use-chat-projects";
import { useMatch } from "react-router";
import { CHANGELOG, type ChangelogEntry, type ChangelogTarget } from "@/changelog";
import { Button } from "@/components/ui/button";
import type { Changelog } from "@/hooks/use-changelog";
import { cn, reducedMotion } from "@/lib/utils";

/** How many changes the preview names, and how many crates fit on its belt. */
const NAMED = 3;
const CRATES = 5;
/** How long the preview takes to fold away. */
const LEAVE_MS = 200;

const KIND = {
  new: { label: "Feature", icon: SparklesIcon },
  improved: { label: "Improvement", icon: ArrowUpIcon },
  fixed: { label: "Bug fix", icon: BugIcon },
} as const;

function KindBadge({ kind }: { kind: ChangelogEntry["kind"] }) {
  const { label, icon: Icon } = KIND[kind];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex size-4 shrink-0 items-center justify-center align-text-bottom text-muted-foreground"
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </span>
  );
}

function formatDate(date: string) {
  // Midday, so no time zone moves it to another day.
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
  });
}

/** The new changes ride in as closed crates, the belt stops, and each one opens. */
function Belt({ entries }: { entries: readonly ChangelogEntry[] }) {
  return (
    <div
      aria-hidden="true"
      className="relative h-27 overflow-hidden border-b border-foreground/20 bg-muted bg-[radial-gradient(color-mix(in_oklab,var(--foreground)_16%,transparent)_1px,transparent_1px)] bg-size-[12px_12px]"
    >
      <div className="absolute inset-x-0 bottom-5 flex items-end justify-center gap-3 motion-safe:animate-ride">
        {entries.slice(0, CRATES).map(({ id, icon: Icon }, index) => (
          <span
            key={id}
            className={cn(
              "relative grid place-items-center border-2 border-foreground bg-card",
              index === 0 ? "size-14 [&_svg]:size-7" : "size-11 [&_svg]:size-5",
            )}
          >
            <PackageIcon
              className="absolute motion-safe:animate-unbox motion-reduce:hidden"
              style={{ animationDelay: `${2100 + index * 140}ms` }}
            />
            <Icon
              className="motion-safe:animate-pop"
              style={{ animationDelay: `${2200 + index * 140}ms` }}
            />
          </span>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 h-5 border-t-2 border-foreground bg-card bg-[repeating-linear-gradient(115deg,transparent_0_10px,color-mix(in_oklab,var(--foreground)_22%,transparent)_10px_12px)] motion-safe:animate-belt" />
    </div>
  );
}

function Preview({ changelog }: { changelog: Changelog }) {
  const { unseen, dismiss, show } = changelog;
  const [leaving, setLeaving] = useState(false);
  const [latest, ...others] = unseen;
  if (!latest) return null;
  const more = unseen.length - NAMED;

  function leave() {
    setLeaving(true);
    setTimeout(dismiss, reducedMotion() ? 0 : LEAVE_MS);
  }

  return (
    <section
      aria-label="New in Boxes"
      className={cn(
        // A panel open beside the page has the corner: this steps out until it closes.
        "fixed right-5 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-20 w-[min(22rem,calc(100vw-2.5rem))] origin-bottom-right transition-[opacity,scale] duration-200 in-data-[side-panel]:pointer-events-none in-data-[side-panel]:scale-75 in-data-[side-panel]:opacity-0! motion-reduce:transition-none border border-foreground/30 bg-popover text-xs text-popover-foreground shadow-[0_12px_40px_-8px_rgb(0_0_0/0.35)] dark:shadow-black/70",
        leaving
          ? "pointer-events-none motion-safe:animate-out motion-safe:fade-out-0 motion-safe:zoom-out-75 motion-safe:duration-200 fill-mode-forwards"
          : "motion-safe:animate-enter [animation-delay:700ms]",
      )}
    >
      <Belt entries={unseen} />
      <Button
        variant="outline"
        size="icon-sm"
        aria-label="Dismiss"
        className="absolute top-2 right-2 bg-card dark:bg-card"
        onClick={leave}
      >
        <XIcon />
      </Button>
      <div className="grid grid-cols-1 gap-3 p-4">
        <div className="grid gap-1">
          <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <KindBadge kind={latest.kind} />
            {unseen.length === 1 ? "Fresh off the line" : `${unseen.length} fresh off the line`}
          </p>
          <h2 className="text-sm font-semibold text-balance">{latest.title}</h2>
          <p className="text-muted-foreground">{latest.summary}</p>
        </div>
        {others.length > 0 && (
          <ul className="grid grid-cols-1 border-t pt-1.5">
            {others.slice(0, NAMED - 1).map(({ id, icon: Icon, title, kind }) => (
              <li key={id}>
                <button
                  type="button"
                  onClick={() => show(id)}
                  className="group flex w-full cursor-pointer items-center gap-2 py-1.5 text-left outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <span className="line-clamp-2 min-w-0 flex-1">{title}</span>
                  <KindBadge kind={kind} />
                </button>
              </li>
            ))}
            {more > 0 && <li className="py-1 text-muted-foreground">and {more} more</li>}
          </ul>
        )}
        <Button onClick={() => show(unseen.length === 1 ? latest.id : null)}>
          See what’s new <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </div>
    </section>
  );
}

function List({ changelog, current }: { changelog: Changelog; current: string | null }) {
  return (
    <ol className="pb-4">
      {CHANGELOG.map(({ id, date, icon: Icon, title, summary, kind }, index) => (
        <li key={id}>
          {date !== CHANGELOG[index - 1]?.date && (
            <h3 className="sticky top-0 z-10 border-b bg-popover px-4 pt-4 pb-2 font-medium text-muted-foreground">
              {formatDate(date)}
            </h3>
          )}
          <button
            type="button"
            aria-current={id === current || undefined}
            onClick={() => changelog.select(id)}
            className="group flex w-full cursor-pointer gap-3 border-b px-4 py-3 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-muted aria-[current]:shadow-[inset_3px_0_0_var(--foreground)]"
          >
            <span className="relative grid size-9 shrink-0 place-items-center border border-foreground/30 bg-card transition-colors group-hover:border-foreground group-hover:bg-primary group-hover:text-primary-foreground group-aria-[current]:border-foreground group-aria-[current]:bg-primary group-aria-[current]:text-primary-foreground">
              <Icon aria-hidden="true" className="size-4.5" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex items-start gap-2 font-medium">
                <span className="flex-1">{title}</span>
                <KindBadge kind={kind} />
                {changelog.fresh.includes(id) && (
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-positive">
                    <span className="sr-only">Unread</span>
                  </span>
                )}
              </span>
              <span className="line-clamp-2 text-muted-foreground">{summary}</span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function Detail({
  entry,
  changelog,
  onAction,
}: {
  entry: ChangelogEntry;
  changelog: Changelog;
  onAction: (to: ChangelogTarget) => void;
}) {
  const { jiraDemo, reviewsAvailable } = useSession();
  const { kind, date, icon: Icon, title, summary, points, Demo, action } = entry;
  const index = CHANGELOG.indexOf(entry);
  const newer = CHANGELOG[index - 1];
  const older = CHANGELOG[index + 1];
  return (
    <article aria-label={title} className="flex min-h-full flex-col">
      <div
        className={cn(
          "grid place-items-center border-b bg-muted bg-[radial-gradient(color-mix(in_oklab,var(--foreground)_16%,transparent)_1px,transparent_1px)] bg-size-[12px_12px] p-5",
          changelog.expanded && "md:p-10",
        )}
      >
        {Demo ? (
          <div className="w-full max-w-md">
            <Demo />
          </div>
        ) : (
          <Icon aria-hidden="true" className="size-14 border-2 border-foreground bg-card p-3" />
        )}
      </div>
      <div
        className={cn("mx-auto grid w-full max-w-xl gap-4 p-5", changelog.expanded && "md:py-8")}
      >
        <p className="flex items-center gap-2 text-muted-foreground">
          <KindBadge kind={kind} /> {formatDate(date)}
        </p>
        <div className="grid gap-1.5">
          <h3 className="text-xl font-semibold tracking-tight text-balance">{title}</h3>
          <p className="text-sm text-muted-foreground">{summary}</p>
        </div>
        <ul className="grid gap-2">
          {points.map((point) => (
            <li key={point} className="flex gap-2.5">
              <span aria-hidden="true" className="mt-1.75 size-1.5 shrink-0 bg-foreground" />
              {point}
            </li>
          ))}
        </ul>
        {action &&
          (action.to !== "/jira" || jiraDemo) &&
          (action.to !== "/reviews" || reviewsAvailable) && (
            <Button className="justify-self-start" onClick={() => onAction(action.to)}>
              {action.label} <ArrowRightIcon data-icon="inline-end" />
            </Button>
          )}
      </div>
      <nav aria-label="Updates" className="mt-auto flex justify-between gap-2 border-t p-3">
        <Button
          variant="ghost"
          size="sm"
          disabled={!newer}
          onClick={() => newer && changelog.select(newer.id)}
        >
          <ArrowLeftIcon data-icon="inline-start" /> Newer
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!older}
          onClick={() => older && changelog.select(older.id)}
        >
          Older <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </nav>
    </article>
  );
}

/**
 * The latest changes to the app: a preview of those this browser has not shown yet, a
 * button in the corner, and the window both open, which can grow to fill the screen.
 */
export function ChangelogCorner({
  changelog,
  onAction,
}: {
  changelog: Changelog;
  onAction: (to: ChangelogTarget) => void;
}) {
  const { open, expanded, setExpanded, selected, select, show, close, unseen } = changelog;
  const newChat = useNewChatPage();
  const onTask = !!useMatch("/tasks/:id") || newChat;
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** Where an entry's button leads, followed once the window has let go of the focus. */
  const next = useRef<ChangelogTarget | null>(null);
  const entry =
    CHANGELOG.find(({ id }) => id === selected) ?? (expanded ? CHANGELOG[0] : undefined);
  // A task's message box sits in this corner, so the preview waits for another page.
  const previewing = !open && !onTask && unseen.length > 0;

  function follow(to: ChangelogTarget) {
    next.current = to;
    close();
  }

  // Asked for again while it is open: it has the focus, as when it first opened.
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, [changelog.shown]);

  useEffect(() => {
    scroller.current?.scrollTo?.(0, 0);
  }, [entry?.id]);

  // The page behind stays where it is. Its scrollbar's space is always reserved.
  useEffect(() => {
    if (!expanded) return;
    const { style } = document.documentElement;
    style.overflow = "hidden";
    return () => {
      style.overflow = "";
    };
  }, [expanded]);

  return (
    <Dialog.Root modal={false} open={open} onOpenChange={(next) => (next ? show() : close())}>
      {previewing && <Preview changelog={changelog} />}
      {!previewing && (
        <Dialog.Trigger asChild>
          <Button
            variant="outline"
            aria-label={unseen.length ? `What’s new, ${unseen.length} unread` : "What’s new"}
            title="What’s new"
            className={cn(
              "group fixed right-5 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-20 size-10 cursor-pointer border-foreground/30 bg-card p-0 shadow-md transition-[opacity,scale,background-color] hover:border-foreground hover:bg-primary hover:text-primary-foreground in-data-[side-panel]:pointer-events-none in-data-[side-panel]:scale-75 in-data-[side-panel]:opacity-0! aria-expanded:pointer-events-none aria-expanded:scale-75 aria-expanded:opacity-0 motion-safe:animate-reveal dark:bg-card dark:hover:bg-primary",
              // A panel open beside the page has the corner: the button steps out until it
              // closes. The window itself, once open, stays.
              // Beside a task there is only room for it outside the page's column.
              onTask && "max-[1200px]:hidden",
            )}
          >
            <PackageIcon className="size-5 group-hover:hidden" />
            <PackageOpenIcon className="hidden size-5 group-hover:block" />
            {unseen.length > 0 && (
              <span className="absolute -top-2 -right-2 grid h-5 min-w-5 place-items-center bg-positive px-1 text-[0.6875rem] font-semibold text-background tabular-nums">
                {unseen.length}
              </span>
            )}
          </Button>
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        {open && (
          <div
            aria-hidden="true"
            onClick={() => (expanded ? setExpanded(false) : close())}
            className={cn(
              "fixed inset-0 z-40 bg-black/45 transition-opacity duration-500 motion-reduce:transition-none",
              // On a phone the window is a sheet, and the page behind it is always dimmed.
              expanded
                ? "cursor-zoom-out supports-backdrop-filter:backdrop-blur-xs"
                : "sm:pointer-events-none sm:opacity-0",
            )}
          />
        )}
        <Dialog.Content
          ref={panel}
          tabIndex={-1}
          aria-describedby={undefined}
          // In the corner it is part of the page, which stays live (the command palette
          // included). Expanded, it stands in front of everything.
          role={expanded ? "dialog" : "region"}
          aria-modal={expanded || undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            panel.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            if (!next.current) return;
            event.preventDefault();
            onAction(next.current);
            next.current = null;
          }}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (!expanded) return;
            event.preventDefault();
            setExpanded(false);
          }}
          className={cn(
            "fixed z-40 flex origin-bottom-right flex-col overflow-hidden border border-foreground/30 bg-popover text-xs text-popover-foreground shadow-[0_16px_60px_-12px_rgb(0_0_0/0.45)] outline-none motion-safe:transition-[right,bottom,width,height] motion-safe:duration-500 motion-safe:ease-[cubic-bezier(0.32,0.72,0,1)] dark:shadow-black/80",
            "motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0 motion-safe:data-closed:[animation-duration:180ms] motion-safe:sm:data-open:zoom-in-90 motion-safe:sm:data-closed:zoom-out-90 motion-safe:max-sm:data-open:slide-in-from-bottom motion-safe:max-sm:data-closed:slide-out-to-bottom",
            "max-sm:inset-x-0 max-sm:bottom-0 max-sm:h-[calc(100dvh-2.5rem)] max-sm:w-full max-sm:pb-[env(safe-area-inset-bottom)]",
            expanded
              ? "sm:right-[max(4vw,calc((100vw-80rem)/2))] sm:bottom-[5dvh] sm:h-[90dvh] sm:w-[min(92vw,80rem)]"
              : "sm:right-5 sm:bottom-5 sm:h-[min(40rem,calc(100dvh-5rem))] sm:w-104",
          )}
        >
          <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
            {entry && !expanded ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="All updates"
                onClick={() => select(null)}
              >
                <ArrowLeftIcon />
              </Button>
            ) : (
              <PackageOpenIcon aria-hidden="true" className="mx-1 size-4.5" />
            )}
            <Dialog.Title className="flex-1 text-sm font-semibold">What’s new</Dialog.Title>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={expanded ? "Shrink" : "Expand"}
              title={expanded ? "Shrink" : "Expand"}
              className={cn(!expanded && "max-md:hidden")}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close" title="Close">
                <XIcon />
              </Button>
            </Dialog.Close>
          </header>
          <div
            // A new layout fades in once the window is nearly its new size, so no line
            // is seen wrapping again and again as the edges move.
            key={expanded ? "expanded" : "corner"}
            className="flex min-h-0 flex-1 motion-safe:animate-reveal [animation-delay:200ms]"
          >
            {(expanded || !entry) && (
              <div
                className={cn(
                  "overflow-y-auto overscroll-contain",
                  expanded ? "w-80 shrink-0 border-r max-md:hidden" : "flex-1",
                )}
              >
                <List changelog={changelog} current={entry?.id ?? null} />
              </div>
            )}
            {entry && (
              <div ref={scroller} className="min-w-0 flex-1 overflow-y-auto overscroll-contain">
                <div key={entry.id} className="h-full motion-safe:animate-reveal">
                  <Detail entry={entry} changelog={changelog} onAction={follow} />
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

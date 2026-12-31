import {
  BotIcon,
  ChevronRightIcon,
  DatabaseIcon,
  GitPullRequestIcon,
  HomeIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import type { Area } from "@af/admin-api";
import { useApp } from "@/lib/app-info";
import { setFold, unfold, useFolds } from "@/lib/folds";
import { useOverview } from "@/lib/overview";
import { isThere, placeOf, SECTIONS, type Entry } from "@/lib/places";
import { cn } from "@/lib/utils";

export const ICONS = {
  home: HomeIcon,
  index: DatabaseIcon,
  reviews: GitPullRequestIcon,
  chats: BotIcon,
};

const ITEM =
  "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:text-foreground";
/** The line that sub links hang from. The current one marks its place on it. */
const BRANCH = "ml-[0.9375rem] grid border-l pl-2";
const MARK =
  "before:absolute before:inset-y-0 before:-left-[calc(0.5rem+1px)] before:w-0.5 before:bg-foreground";

/**
 * The three parts, each with its pages below it. A row leads to its page and shows what is below.
 * On that page already, it hides that or shows it again. The caret does so from anywhere. A part
 * that needs a look has a mark.
 */
export function Navigation({ onGo }: { onGo?: () => void }) {
  const { items } = useOverview();
  const app = useApp();
  const folds = useFolds();
  const { pathname } = useLocation();
  const place = placeOf(pathname);
  const current = place.at(-1);

  // Whoever comes to a part sees its pages. Whoever closes it while there keeps it closed.
  const within = place.flatMap(({ to, entries }) => (entries ? [to] : [])).join(" ");
  const before = useRef(within);
  useLayoutEffect(() => {
    if (before.current === within) return;
    before.current = within;
    within.split(" ").forEach(unfold);
  }, [within]);

  // A part stays open after somebody leaves it. Closing it would move the rows below it just as
  // they are clicked.
  const part = place[0]?.to;
  const [visited, setVisited] = useState<string[]>([]);
  if (part && !visited.includes(part)) setVisited([...visited, part]);

  /**
   * Only what somebody has come to is open, unless they choose otherwise. A third level closes
   * again when they leave it.
   */
  const isOpen = (entry: Entry) =>
    !!entry.entries && (folds[entry.to] ?? (place.includes(entry) || visited.includes(entry.to)));

  const row = (entry: Entry, { top, children }: { top: boolean; children: ReactNode }) => {
    const open = isOpen(entry);
    // The current page may be hidden in it. Then this is the closest that can be seen.
    const hides = !open && place.includes(entry);
    return (
      <div className={cn("relative", !top && (entry === current || hides) && MARK)}>
        <Link
          to={entry.to}
          onClick={(event) => {
            // With one of these, the browser opens it elsewhere.
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (entry.entries && pathname === entry.to) {
              event.preventDefault();
              setFold(entry.to, !open);
              return;
            }
            unfold(entry.to);
            onGo?.();
          }}
          aria-current={entry === current ? "page" : hides ? "true" : undefined}
          className={cn(
            ITEM,
            top ? "h-8 font-medium" : "text-foreground/80",
            entry.entries && "pr-8",
          )}
        >
          {children}
        </Link>
        {entry.entries && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Pages of ${entry.label}`}
            onClick={() => setFold(entry.to, !open)}
            className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 transition-transform motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
          </button>
        )}
      </div>
    );
  };
  const branch = (entries: Entry[]) => (
    <ul className={BRANCH}>
      {entries
        .filter((entry) => isThere(entry, app))
        .map((entry) => (
          <li key={entry.to}>
            {row(entry, {
              top: false,
              children: <span className="truncate">{entry.label}</span>,
            })}
            {entry.entries && isOpen(entry) && branch(entry.entries)}
          </li>
        ))}
    </ul>
  );
  const toneOf = (area: Area) => {
    const mine = items.filter((item) => item.area === area);
    return mine.length ? (mine.some(({ tone }) => tone === "bad") ? "bad" : "warn") : undefined;
  };
  return (
    // The edges fade where there is more above or below. Positioned, so that text for screen
    // readers scrolls with its row.
    <nav
      aria-label="Pages"
      className="relative min-h-0 flex-1 scroll-fade-y overflow-y-auto overscroll-contain p-2"
    >
      <ul>
        {SECTIONS.map((section) => {
          const Icon = ICONS[section.area];
          const tone = toneOf(section.area);
          return (
            <li key={section.area}>
              {row(section, {
                top: true,
                children: (
                  <>
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span className="truncate">{section.label}</span>{" "}
                    {tone && (
                      <span
                        title="Something here needs a look"
                        className={cn("size-1.5", tone === "bad" ? "bg-negative" : "bg-warning")}
                      >
                        <span className="sr-only">needs a look</span>
                      </span>
                    )}
                  </>
                ),
              })}
              {isOpen(section) && branch(section.entries)}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

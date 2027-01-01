import {
  BotIcon,
  ChevronRightIcon,
  DatabaseIcon,
  GitPullRequestIcon,
  HomeIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router";
import { ATTENTION } from "@/components/attention";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useApp } from "@/lib/app-info";
import { setFold, unfold, useFolds } from "@/lib/folds";
import { useOverview } from "@/lib/overview";
import {
  isGroup,
  isThere,
  OVERVIEW,
  PARTS,
  placeOf,
  type Entry,
  type Group,
  type Leaf,
  type Part,
} from "@/lib/places";
import { cn } from "@/lib/utils";

export const ICONS = {
  home: HomeIcon,
  index: DatabaseIcon,
  reviews: GitPullRequestIcon,
  chats: BotIcon,
};

const ITEM =
  "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:text-foreground";
/** The line that the pages of a group hang from. The current one marks its place on it. */
const BRANCH = "ml-[0.9375rem] grid border-l pl-2";
const MARK =
  "before:absolute before:inset-y-0 before:-left-[calc(0.5rem+1px)] before:w-0.5 before:bg-foreground";
const idsOf = (place: Entry[]) => place.flatMap((entry) => (isGroup(entry) ? [entry.id] : []));

/**
 * The three parts with their pages. A group only opens and closes, wherever on its row somebody
 * clicks, and a page is only a link. What needs a look is written right below its part, also while
 * that is closed, and leads to where somebody can do something about it.
 */
export function Navigation({ onGo }: { onGo?: () => void }) {
  const { items } = useOverview();
  const app = useApp();
  const folds = useFolds();
  const place = placeOf(useLocation().pathname);
  const current = place.at(-1);

  // Whoever comes to a page sees it here. Whoever closes its group while there keeps it closed.
  const within = idsOf(place).join(" ");
  const before = useRef(within);
  useLayoutEffect(() => {
    if (before.current === within) return;
    before.current = within;
    within.split(" ").forEach(unfold);
  }, [within]);

  // A group stays open after somebody leaves it. Closing it would move the rows below it just as
  // they are clicked.
  const [visited, setVisited] = useState<string[]>([]);
  const arrived = idsOf(place).filter((id) => !visited.includes(id));
  if (arrived.length) setVisited([...visited, ...arrived]);

  /** Only what somebody has come to is open, unless they choose otherwise. */
  const isOpen = (group: Group) =>
    folds[group.id] ?? (place.includes(group) || visited.includes(group.id));

  // With several groups open, the current page can be further down than the window goes.
  const list = useRef<HTMLUListElement>(null);
  const at = current && !isGroup(current) ? current.to : undefined;
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const follow = (event: MouseEvent) => {
    // With one of these, the browser opens it elsewhere.
    if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) onGo?.();
  };
  const page = (leaf: Leaf, children: ReactNode, top = false) => (
    <li key={leaf.to} className={cn("relative", !top && leaf === current && MARK)}>
      <Link
        to={leaf.to}
        onClick={follow}
        aria-current={leaf === current ? "page" : undefined}
        className={cn(ITEM, top ? "h-8 font-medium" : "text-foreground/80")}
      >
        {children}
      </Link>
    </li>
  );
  const fold = (group: Group, children: ReactNode, top = false) => {
    const open = isOpen(group);
    // The current page is hidden in it. Then this is the closest that can be seen.
    const hides = !open && place.includes(group);
    return (
      <Collapsible
        key={group.id}
        asChild
        open={open}
        onOpenChange={(open) => setFold(group.id, open)}
      >
        <li className={cn("relative", !top && hides && MARK)}>
          <CollapsibleTrigger
            aria-current={hides ? "true" : undefined}
            className={cn(ITEM, top ? "h-8 font-medium" : "text-foreground/80")}
          >
            {children}
            <ChevronRightIcon
              aria-hidden="true"
              className="ml-auto size-3.5 shrink-0 text-muted-foreground group-hover/trigger:text-foreground motion-safe:transition-transform group-aria-expanded/trigger:rotate-90"
            />
          </CollapsibleTrigger>
          {top && trouble(group)}
          <CollapsibleContent>
            <ul aria-label={group.label} className={cn(BRANCH, top && "mb-2")}>
              {group.entries
                .filter((entry) => isThere(entry, app))
                .map((entry) => {
                  const name = <span className="truncate">{entry.label}</span>;
                  return isGroup(entry) ? fold(entry, name) : page(entry, name);
                })}
            </ul>
          </CollapsibleContent>
        </li>
      </Collapsible>
    );
  };
  const trouble = (part: Group) => {
    const mine = items.filter(({ area }) => area === part.id);
    if (!mine.length) return null;
    return (
      <ul aria-label={`What needs a look in ${part.label}`} className="mb-1">
        {mine.map(({ tone, title, short, to }) => {
          const { icon: Icon, className, label } = ATTENTION[tone];
          return (
            <li key={title}>
              <Link to={to} title={title} onClick={follow} className={cn(ITEM, "pl-8")}>
                <Icon aria-label={label} className={cn("size-3.5 shrink-0", className)} />
                <span className="truncate">{short}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    );
  };
  const named = (part: Pick<Part, "label"> & { id: keyof typeof ICONS }) => {
    const Icon = ICONS[part.id];
    return (
      <>
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="truncate">{part.label}</span>
      </>
    );
  };
  return (
    // The edges fade where there is more above or below. Positioned, so that text for screen
    // readers scrolls with its row.
    <nav
      aria-label="Pages"
      className="relative min-h-0 flex-1 scroll-fade-y overflow-y-auto overscroll-contain p-2"
    >
      <ul ref={list}>
        {page(OVERVIEW, named({ ...OVERVIEW, id: "home" }), true)}
        {PARTS.map((part) => fold(part, named(part), true))}
      </ul>
    </nav>
  );
}

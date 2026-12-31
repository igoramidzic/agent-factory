import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { homeOf, isGroup, placeOf } from "@/lib/places";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  to: string;
}

/**
 * How many pages above its own fit beside the title. Of more, only the last is named, and a menu
 * has the others. So the menu never has just one.
 */
const ABOVE = 2;

/** Where the title is, there is room for buttons. */
const Slot = createContext<HTMLElement | null>(null);

/** What can be done on a page. It stands beside the title, wherever on the page it is written. */
export function Actions({ children }: { children: ReactNode }) {
  const slot = use(Slot);
  return slot && createPortal(children, slot);
}

/**
 * The column that everything on a page is in, below its title. It fades in whole.
 * The space at its end lets one scroll the last of it up to where it is easy to read.
 */
export function Page({
  title,
  tab = title,
  icon,
  mark,
  within = [],
  note,
  children,
}: {
  title: string;
  /** What the tab of the browser says, where the title is not enough without what is above it. */
  tab?: string;
  icon?: ReactNode;
  /** What kind of thing the page is about, beside its title. */
  mark?: ReactNode;
  /** What the page is a part of, besides the pages of the navigation. */
  within?: Crumb[];
  /** What one has to know to read the page right, below all else. Most pages need none. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    document.title = `${tab} · Agent Factory admin`;
  }, [tab]);
  return (
    <Slot value={slot}>
      <Heading title={title} icon={icon} mark={mark} within={within} actions={setSlot} />
      <div className="mx-auto grid w-full max-w-6xl animate-reveal grid-cols-[minmax(0,1fr)] gap-6 px-4 pt-5 pb-[40vh] motion-reduce:animate-none md:px-8 md:pt-6 print:block print:animate-none print:p-0">
        {children}
        {note && <p className="max-w-3xl leading-relaxed text-muted-foreground">{note}</p>}
      </div>
    </Slot>
  );
}

/**
 * The title of the page, at the end of the way that leads to it from its part. It stays in view
 * where there is room for that. On a phone the way has a line of its own. Of a long way only the
 * last page is named, and a menu has the rest.
 */
function Heading({
  title,
  icon,
  mark,
  within,
  actions,
}: {
  title: string;
  icon: ReactNode;
  mark: ReactNode;
  within: Crumb[];
  /** Gets the place for the buttons. */
  actions: (slot: HTMLElement | null) => void;
}) {
  const { pathname } = useLocation();
  const place = placeOf(pathname);
  const last = place.at(-1);
  const own = !!last && !isGroup(last) && last.to === pathname;
  const way = [
    ...(own ? place.slice(0, -1) : place).map((entry) => ({
      label: entry.label,
      to: homeOf(entry),
      className: "shrink-0",
    })),
    // What has a name of its own can be long.
    ...within.map((entry) => ({
      ...entry,
      className: "max-w-60 shrink-0 lg:max-w-40 xl:max-w-60",
    })),
  ];
  const hidden = way.length > ABOVE ? way.slice(0, -1) : [];
  const crumb = ({ label, to, className }: (typeof way)[number]) => (
    <li key={label} className={cn("flex items-center gap-1.5", className)}>
      {/* The name of a group leads to its first page, unless this is it. */}
      {to === pathname ? (
        <span className="truncate">{label}</span>
      ) : (
        <Link
          to={to}
          className="truncate outline-none hover:text-foreground focus-visible:text-foreground focus-visible:underline"
        >
          {label}
        </Link>
      )}
      <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
    </li>
  );
  return (
    <div className="z-20 border-b bg-background lg:sticky lg:top-0 print:hidden">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 md:px-8 lg:h-11 lg:flex-nowrap lg:py-0">
        <nav aria-label="Breadcrumbs" className="min-w-0 grow basis-44">
          <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground lg:flex-nowrap">
            {hidden.length > 0 && (
              <li className="flex shrink-0 items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label="Pages further up">
                      <EllipsisIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {hidden.map(({ label, to }) => (
                      <DropdownMenuItem key={label} asChild>
                        <Link to={to}>{label}</Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
              </li>
            )}
            {way.slice(hidden.length).map(crumb)}
            <li
              aria-current="page"
              className="flex min-w-0 flex-wrap items-center gap-x-2 text-foreground max-lg:basis-full lg:flex-nowrap"
            >
              <h1 className="flex items-center gap-1.5 font-semibold">
                {icon}
                <span title={title} className="[overflow-wrap:anywhere] lg:line-clamp-2">
                  {title}
                </span>
              </h1>
              {mark}
            </li>
          </ol>
        </nav>
        <div ref={actions} className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden" />
      </div>
    </div>
  );
}

/** Facts about the one thing that a page is about, in a line. */
export const Intro = ({ children }: { children: ReactNode }) => (
  <p className="max-w-3xl leading-relaxed text-muted-foreground">{children}</p>
);

export function Section({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("grid grid-cols-[minmax(0,1fr)] gap-3", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="grid gap-0.5">
          <h2 className="text-sm font-medium">{title}</h2>
          {description && <p className="max-w-3xl text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A surface for things that belong together. On a phone it runs from edge to edge. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "bg-card ring-1 ring-foreground/10 max-md:-mx-4 max-md:ring-0 max-md:[border-block:1px_solid_var(--border)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Two of them side by side, where there is room. */
export const Columns = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">{children}</div>
);

/** What stands in place of a list that has nothing in it. */
export function Nothing({ children }: { children: ReactNode }) {
  return <p className="px-4 py-8 text-center text-balance text-muted-foreground">{children}</p>;
}

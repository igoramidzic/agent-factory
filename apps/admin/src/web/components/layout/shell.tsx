import { DatabaseIcon, MenuIcon, SearchIcon, UnplugIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { ITEM, Navigation } from "@/components/layout/navigation";
import { Palette } from "@/components/layout/palette";
import { ThemeMenu } from "@/components/layout/theme-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { isSilence } from "@/lib/api";
import { useApp } from "@/lib/app-info";
import { formatClock } from "@/lib/format";
import { SEARCH_KEYS } from "@/lib/keys";
import { useOverview } from "@/lib/overview";
import { cn } from "@/lib/utils";

/** The roofline of Agent Factory, as in the web app. */
function Brand() {
  return (
    <Link
      to="/"
      className="flex items-center gap-2 font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" className="size-6 shrink-0">
        <rect width="16" height="16" className="fill-primary" />
        <path d="M3 13V7l3 2V7l3 2V3h4v10z" className="fill-primary-foreground" />
      </svg>
      <span className="truncate">
        Agent Factory <span className="font-normal text-muted-foreground">admin</span>
      </span>
    </Link>
  );
}

function Foot() {
  const { name, host } = useApp().database;
  return (
    <div className="grid gap-1 border-t p-2">
      <div
        title={`Everything here comes from the database ${name} on ${host}`}
        className="flex min-w-0 items-start gap-2 px-2 py-1"
      >
        <DatabaseIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0">
          <span className="truncate">{name}</span>
          <span className="truncate text-muted-foreground">{host}</span>
        </span>
      </div>
      <div className="flex items-center justify-between pl-2 text-muted-foreground">
        Theme
        <ThemeMenu />
      </div>
    </div>
  );
}

/** The quickest way to anything that has a name. */
const Search = ({ onOpen }: { onOpen: () => void }) => (
  <div className="p-2">
    <button
      type="button"
      onClick={onOpen}
      className={cn(ITEM, "h-8 border bg-background text-muted-foreground hover:bg-background")}
    >
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
      <span className="flex-1 truncate">Go to…</span>
      <kbd aria-hidden="true" className="font-sans">
        {SEARCH_KEYS}
      </kbd>
    </button>
  </div>
);

/** Says that nothing on the page is new any more. It goes away once the app answers again. */
function Silence() {
  const { error, dataUpdatedAt } = useOverview().query;
  return (
    <div role="alert" className="print:hidden">
      {isSilence(error) && (
        <p className="flex items-start gap-2 border-b border-negative bg-background px-4 py-2.5 md:px-8">
          <UnplugIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-negative" />
          <span>
            The admin app does not answer. Is it still running?
            {dataUpdatedAt > 0 && ` What you see is from ${formatClock(dataUpdatedAt)}.`}
          </span>
        </p>
      )}
    </div>
  );
}

const SURFACE = "bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]";

/** The navigation beside the page. Where there is no room for it, it opens over the page. */
export function Shell() {
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const main = useRef<HTMLElement>(null);
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  // What a page shows is in its path, or in one of these two.
  const shown = [location.pathname, query.get("key"), query.get("id")].join(" ");
  // Another page starts at its top. A filter leaves the view where it is.
  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [shown]);
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setPalette((open) => !open);
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);
  return (
    <div className="flex h-dvh flex-col lg:flex-row print:block print:h-auto">
      <a
        href="#content"
        className="sr-only z-50 border border-ring bg-background font-medium focus:not-sr-only focus:absolute focus:m-2 focus:px-3 focus:py-2"
      >
        Skip to the page
      </a>
      <aside className={cn("hidden w-64 shrink-0 flex-col border-r lg:flex print:hidden", SURFACE)}>
        <div className="flex h-11 items-center px-4">
          <Brand />
        </div>
        <Search onOpen={() => setPalette(true)} />
        <Navigation />
        <Foot />
      </aside>
      <header
        className={cn(
          "flex h-12 shrink-0 items-center gap-2 border-b px-2 lg:hidden print:hidden",
          SURFACE,
        )}
      >
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open the menu"
          onClick={() => setMenu(true)}
        >
          <MenuIcon />
        </Button>
        <Brand />
      </header>
      <Dialog open={menu} onOpenChange={setMenu}>
        <DialogContent
          aria-describedby={undefined}
          className={cn(
            "top-0 left-0 flex h-dvh max-h-none w-72 max-w-[85vw] translate-x-0 translate-y-0 flex-col gap-0 p-0",
            SURFACE,
          )}
        >
          <DialogTitle className="flex h-12 items-center px-4">Menu</DialogTitle>
          <Search
            onOpen={() => {
              setMenu(false);
              setPalette(true);
            }}
          />
          <Navigation onGo={() => setMenu(false)} />
          <Foot />
        </DialogContent>
      </Dialog>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col print:block">
        <Silence />
        <main
          ref={main}
          id="content"
          tabIndex={-1}
          // Text that is only for a screen reader is placed by it, and would lengthen the window.
          className="relative min-h-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable] print:overflow-visible print:[scrollbar-gutter:auto]"
        >
          <Outlet />
        </main>
      </div>
      <Palette open={palette} onOpenChange={setPalette} />
    </div>
  );
}

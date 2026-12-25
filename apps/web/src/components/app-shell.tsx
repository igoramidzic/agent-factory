import { MenuIcon, PanelLeftOpenIcon, SquarePenIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useMatch, useNavigate } from "react-router";
import { useHomeRepoLabel } from "@/hooks/use-repo-label";
import { RepoLabelContext } from "@/lib/repo-label";
import type { ChangelogTarget } from "@/changelog";
import { ChangelogButton, ChangelogDialog } from "@/components/changelog";
import { BrandMark } from "@/components/layout/brand-mark";
import { NeedsYouCount } from "@/components/needs-you-count";
import { CommandPalette } from "@/components/command-palette";
import { ConnectAgent } from "@/components/connect-agent";
import { ComposerDock } from "@/components/composer-dock";
import { Snow } from "@/components/snow";
import { Sidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { UserMenu } from "@/components/user-menu";
import { TasksReady, useTaskUpdates } from "@/hooks/use-task-updates";
import { useChangelog } from "@/hooks/use-changelog";
import { useTaskNotifications } from "@/hooks/use-task-notifications";
import { API_BASE_URL, useSession } from "@/lib/session";
import { readSidebarPrefs, saveSidebarPrefs, sidebarKey, type SidebarPrefs } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

export function AppShell() {
  const ready = useTaskUpdates();
  const repoLabel = useHomeRepoLabel();
  return (
    <TasksReady.Provider value={ready}>
      <RepoLabelContext.Provider value={repoLabel}>
        <ComposerDock>
          <Shell />
        </ComposerDock>
      </RepoLabelContext.Provider>
    </TasksReady.Provider>
  );
}

/** What the person chose for the sidebar, remembered in this browser. */
function useSidebarPrefs() {
  const { user } = useSession();
  const key = sidebarKey(API_BASE_URL, user.id);
  const [prefs, setPrefs] = useState(() => readSidebarPrefs(key));
  const update = useCallback(
    (change: (prefs: SidebarPrefs) => SidebarPrefs) =>
      setPrefs((prefs) => {
        const next = change(prefs);
        saveSidebarPrefs(key, next);
        return next;
      }),
    [key],
  );
  return [prefs, update] as const;
}

/**
 * The workspace: the sidebar down the left, and the page beside it filling the rest of
 * the window. The window itself never scrolls. Each page scrolls what it shows.
 */
function Shell() {
  const [connectTrigger, setConnectTrigger] = useState<HTMLElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [prefs, setPrefs] = useSidebarPrefs();
  // The drawer, where the sidebar has no room beside the page.
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();
  // Picking somewhere to go puts the drawer away.
  const [at, setAt] = useState(location.key);
  if (at !== location.key) {
    setAt(location.key);
    setDrawer(false);
  }
  useEffect(() => {
    if (!drawer) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setDrawer(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [drawer]);

  const changelog = useChangelog();
  const newChat = !!useMatch("/");
  const navigate = useNavigate();
  const { needsYou, hasUnread } = useTaskNotifications();
  function followChangelog(to: ChangelogTarget) {
    if (to === "palette") setPaletteOpen(true);
    else if (to === "connect") setConnectTrigger(document.body);
    else void navigate(to);
  }
  const account = (compact: boolean) => (
    <UserMenu
      compact={compact}
      onConnect={setConnectTrigger}
      onChangelog={(trigger) => changelog.show(null, trigger)}
    />
  );
  return (
    <>
      <div
        data-slot="workspace"
        data-sidebar={prefs.collapsed ? "collapsed" : "expanded"}
        // The changelog stands in front of the page.
        inert={changelog.open}
        className="group/workspace flex h-dvh w-full min-w-0 overflow-hidden bg-background"
      >
        <Sidebar
          open={drawer}
          onClose={() => setDrawer(false)}
          collapsed={prefs.collapsed}
          onCollapse={() => setPrefs((prefs) => ({ ...prefs, collapsed: true }))}
          folded={prefs.folded}
          sort={prefs.sort}
          onPrefs={setPrefs}
          search={
            <CommandPalette
              open={paletteOpen}
              onOpenChange={setPaletteOpen}
              onChangelog={(trigger) => changelog.show(null, trigger)}
              onConnect={setConnectTrigger}
            />
          }
          account={account(false)}
          needsYou={needsYou}
          hasUnread={hasUnread}
        />
        {/* Behind the drawer: a press anywhere else puts it away. */}
        <div
          aria-hidden="true"
          className={cn(
            "fixed inset-0 z-30 bg-background/70 transition-opacity duration-200 lg:hidden motion-reduce:transition-none",
            drawer ? "opacity-100" : "pointer-events-none opacity-0",
          )}
          onClick={() => setDrawer(false)}
        />
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* Where the sidebar closed beside the page, the way back to it. */}
          {prefs.collapsed && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={needsYou > 0 ? `Expand sidebar, ${needsYou} need you` : "Expand sidebar"}
              title="Expand sidebar"
              onClick={() => setPrefs((prefs) => ({ ...prefs, collapsed: false }))}
              className={cn(
                "absolute top-2 left-2 z-20 text-muted-foreground max-lg:hidden",
                "transition-opacity delay-150 duration-300 starting:opacity-0 motion-reduce:transition-none",
              )}
            >
              <PanelLeftOpenIcon />
              <NeedsYouCount count={needsYou} className="absolute -top-0.5 -right-0.5" />
            </Button>
          )}
          <header className="flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b px-2 pt-[env(safe-area-inset-top)] lg:hidden">
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              aria-label={needsYou > 0 ? `Open sidebar, ${needsYou} need you` : "Open sidebar"}
              aria-expanded={drawer}
              onClick={() => setDrawer(true)}
            >
              <MenuIcon />
              <NeedsYouCount count={needsYou} className="absolute top-0 right-0" />
            </Button>
            <Link to="/" tabIndex={-1} aria-hidden="true" className="flex items-center gap-2">
              <BrandMark />
              <span className="text-sm font-semibold tracking-tight">Boxes</span>
            </Link>
            <Button asChild variant="ghost" size="icon" className="ml-auto" title="New chat">
              <Link to="/" aria-label="Start a new chat">
                <SquarePenIcon />
              </Link>
            </Button>
          </header>
          <main className="relative min-h-0 flex-1 overflow-y-auto">
            {newChat && (
              <Snow>
                <ChangelogButton changelog={changelog} />
              </Snow>
            )}
            <Outlet />
          </main>
        </div>
      </div>
      {connectTrigger && (
        <ConnectAgent
          onClose={() => setConnectTrigger(null)}
          restoreFocus={() => connectTrigger.focus({ preventScroll: true })}
        />
      )}
      <ChangelogDialog changelog={changelog} onAction={followChangelog} />
    </>
  );
}

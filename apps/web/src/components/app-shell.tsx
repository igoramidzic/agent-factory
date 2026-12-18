import {
  UsersIcon,
  CompassIcon,
  ListIcon,
  PackageOpenIcon,
  PaletteIcon,
  PlugIcon,
  LogOutIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useRef, useState } from "react";
import { Link, Outlet, useNavigate, useMatch, useSearchParams } from "react-router";
import { useRecentTasks } from "@/hooks/use-tasks";
import { useHomeRepoLabel } from "@/hooks/use-repo-label";
import { RepoLabelContext } from "@/lib/repo-label";
import type { ChangelogTarget } from "@/changelog";
import { ChangelogCorner } from "@/components/changelog";
import { BrandMark } from "@/components/layout/brand-mark";
import { NeedsYouCount } from "@/components/needs-you-count";
import { NotificationsMenu } from "@/components/notifications-menu";
import { CommandPalette } from "@/components/command-palette";
import { ConnectAgent } from "@/components/connect-agent";
import { ThemeSwatch } from "@/components/themes";
import { TourGuide } from "@/components/task-tour";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TasksReady, useTaskUpdates } from "@/hooks/use-task-updates";
import { useChangelog } from "@/hooks/use-changelog";
import { useTaskTour } from "@/hooks/use-task-tour";
import { useTaskNotifications } from "@/hooks/use-task-notifications";
import { useSession } from "@/lib/session";
import { isTheme, THEME_LABELS, THEME_OPTIONS } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Raised and underlined for the current page; muted for the rest. */
const navLinkClass = (active: boolean) =>
  cn(
    "max-sm:px-1.5",
    active
      ? "border-foreground/15 bg-muted text-foreground shadow-[inset_0_-2px_0_var(--foreground)] dark:border-foreground/20 dark:bg-foreground/15"
      : "text-muted-foreground",
  );

function TeamLink({ active }: { active: boolean }) {
  const tasks = useRecentTasks("others");
  if (!tasks?.length && !active) return null;
  const working = tasks?.filter((task) => task.status === "running").length ?? 0;
  return (
    <Button asChild variant="ghost" size="sm" className={navLinkClass(active)}>
      <Link
        to="/tasks?tasks=team"
        aria-label={working ? `Team tasks, ${working} working` : "Team tasks"}
        aria-current={active ? "page" : undefined}
      >
        <UsersIcon className="hidden sm:block" />
        <span>
          Team<span className="max-sm:hidden"> tasks</span>
        </span>
        {working > 0 && <span className="max-md:sr-only">· {working} working</span>}
      </Link>
    </Button>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0]![0]! + parts.at(-1)![0]! : name.slice(0, 2);
  return letters.toUpperCase();
}

function ThemeMenu() {
  const { theme = "system", setTheme } = useTheme();
  const current = isTheme(theme) ? theme : "system";
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="[&>svg:last-child]:ml-0">
        <PaletteIcon /> Theme
        <span className="ml-auto text-muted-foreground">{THEME_LABELS[current]}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          className="max-h-[min(26rem,100dvh-1rem)] w-48 overflow-y-auto overscroll-contain max-sm:max-h-[calc(100dvh-12rem)] max-sm:w-60 max-sm:data-[side=left]:translate-x-full max-sm:data-[side=right]:-translate-x-full max-sm:translate-y-9"
          collisionPadding={8}
        >
          <DropdownMenuRadioGroup value={current} onValueChange={setTheme}>
            {THEME_OPTIONS.map((value) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <ThemeSwatch theme={value} /> {THEME_LABELS[value]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function UserMenu({
  onTour,
  onChangelog,
  onConnect,
}: {
  onTour: () => void;
  onChangelog: () => void;
  onConnect: (trigger: HTMLElement | null) => void;
}) {
  const { user, signOut } = useSession();
  const accountButton = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Account"
          ref={accountButton}
          className="cursor-pointer border-input bg-card text-[0.6875rem] font-semibold hover:border-foreground/50 hover:bg-foreground/10 aria-expanded:border-foreground/50 aria-expanded:bg-foreground/10 dark:hover:bg-foreground/15 dark:aria-expanded:bg-foreground/15"
        >
          {initials(user.displayName || user.email)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate font-medium text-foreground">{user.displayName}</span>
          <span className="truncate font-normal">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <NotificationsMenu />
        <ThemeMenu />
        <DropdownMenuItem onSelect={() => onConnect(accountButton.current)}>
          <PlugIcon /> Connect an agent
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onChangelog}>
          <PackageOpenIcon /> What’s new
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onTour}>
          <CompassIcon /> Take the tour
        </DropdownMenuItem>
        {signOut ? <DropdownMenuSeparator /> : null}
        {signOut && (
          <DropdownMenuItem onSelect={signOut}>
            <LogOutIcon /> Sign out
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell() {
  const ready = useTaskUpdates();
  const repoLabel = useHomeRepoLabel();
  return (
    <TasksReady.Provider value={ready}>
      <RepoLabelContext.Provider value={repoLabel}>
        <Shell />
      </RepoLabelContext.Provider>
    </TasksReady.Provider>
  );
}

function Shell() {
  const [connectTrigger, setConnectTrigger] = useState<HTMLElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { seesAllTasks } = useSession();
  const [params] = useSearchParams();
  const onBoard = !!useMatch("/tasks") && !params.get("q")?.trim();
  const team = seesAllTasks && params.get("tasks") === "team";
  const tour = useTaskTour();
  const changelog = useChangelog();
  const navigate = useNavigate();
  const { needsYou, hasUnread } = useTaskNotifications();
  const tasksLabel = [
    "Your tasks",
    hasUnread && "unread updates",
    needsYou > 0 && `${needsYou} need${needsYou === 1 ? "s" : ""} you`,
  ]
    .filter(Boolean)
    .join(", ");
  function followChangelog(to: ChangelogTarget) {
    if (to === "palette") setPaletteOpen(true);
    else if (to === "connect") setConnectTrigger(document.body);
    else void navigate(to);
  }
  // Hidden in place, so nothing moves when the tour gets to it.
  const chrome = cn(
    "motion-safe:transition-opacity motion-safe:duration-500",
    !tour.shows("tasks") && !tour.leaving && "invisible opacity-0",
  );
  return (
    <>
      <div
        // The tour drives: only the steps done by hand leave the page live.
        // At the very end the composer takes the focus as the tour fades out.
        // The expanded changelog covers the page.
        inert={(!!tour.step && !tour.step.manual && !tour.finishing) || changelog.expanded}
        className="flex min-h-svh w-full min-w-0 flex-col bg-background [--header-height:calc(3rem+env(safe-area-inset-top))]"
      >
        <header className="sticky top-0 z-20 h-(--header-height) shrink-0 border-b bg-background pt-[env(safe-area-inset-top)] pr-(--scrollbar)">
          <div className="mx-auto flex h-full w-full max-w-5xl items-center gap-1 px-2 sm:gap-2 sm:px-4 md:px-6">
            <Link to="/tasks" aria-label="Boxes" className="mr-1 flex shrink-0 items-center">
              <BrandMark />
            </Link>
            <nav aria-label="Main" className={cn("flex items-center gap-1", chrome)}>
              <Button asChild variant="ghost" size="sm" className={navLinkClass(onBoard && !team)}>
                <Link
                  to="/tasks"
                  data-tour="nav/tasks"
                  aria-label={tasksLabel}
                  aria-current={onBoard && !team ? "page" : undefined}
                >
                  <ListIcon className="hidden sm:block" />
                  <span className="max-[360px]:hidden">Your tasks</span>
                  <span className="min-[360px]:hidden">Yours</span>
                  {hasUnread && (
                    <span aria-hidden="true" className="size-2 rounded-full bg-positive" />
                  )}
                  <NeedsYouCount count={needsYou} />
                </Link>
              </Button>
              {seesAllTasks && !tour.step && <TeamLink active={onBoard && team} />}
            </nav>
            <div className={cn("ml-auto flex min-w-0 items-center gap-1 sm:gap-2", chrome)}>
              <CommandPalette
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                onChangelog={() => changelog.show()}
                onConnect={setConnectTrigger}
                onTour={tour.restart}
                disabled={!!tour.step}
              />
              <UserMenu
                onConnect={setConnectTrigger}
                onChangelog={() => changelog.show()}
                onTour={tour.restart}
              />
            </div>
          </div>
        </header>
        <main className="flex-1 pb-(--page-end) [--page-end:20svh] has-[[data-slot=task-page]]:[--page-end:0px]">
          <Outlet context={tour} />
        </main>
      </div>
      {connectTrigger && (
        <ConnectAgent
          onClose={() => setConnectTrigger(null)}
          restoreFocus={() => connectTrigger.focus({ preventScroll: true })}
        />
      )}
      {!tour.step && <ChangelogCorner changelog={changelog} onAction={followChangelog} />}
      <TourGuide tour={tour} />
    </>
  );
}

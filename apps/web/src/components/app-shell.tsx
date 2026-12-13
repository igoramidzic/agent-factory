import { useQuery } from "@tanstack/react-query";
import {
  BotIcon,
  ContainerIcon,
  ExternalLinkIcon,
  FlowerIcon,
  FolderGit2Icon,
  Gamepad2Icon,
  ListIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  MoonStarIcon,
  SunIcon,
  type LucideIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { Link, NavLink, Outlet } from "react-router";
import { BrandMark } from "@/components/layout/brand-mark";
import { NewTaskDialog } from "@/components/new-task-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGitLabAvailable } from "@/hooks/use-gitlab";
import { useContainersAvailable } from "@/hooks/use-sandboxes";
import { useSession } from "@/lib/session";
import { isDarkTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

const NAV: NavItem[] = [
  { to: "/", label: "Agents", icon: BotIcon },
  { to: "/tasks", label: "Tasks", icon: ListIcon },
  { to: "/pong", label: "Pong", icon: Gamepad2Icon },
];
/** Shown where the factory's sandboxes are containers the API can see: a local factory. */
const CONTAINERS: NavItem = { to: "/containers", label: "Containers", icon: ContainerIcon };

/** Shown on a local factory: its GitLab connection and the repositories picked from it. */
const REPOSITORIES: NavItem = { to: "/repositories", label: "Repositories", icon: FolderGit2Icon };

/** Raised and underlined for the current page; muted for the rest. */
const navLinkClass = (active: boolean) =>
  cn(
    active
      ? "border-foreground/15 bg-muted text-foreground shadow-[inset_0_-2px_0_var(--foreground)] dark:border-foreground/20 dark:bg-foreground/15"
      : "text-muted-foreground",
  );

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0]![0]! + parts.at(-1)![0]! : name.slice(0, 2);
  return letters.toUpperCase();
}

function ThemeMenu() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Theme" className="text-muted-foreground">
          {resolvedTheme === "midnight" ? (
            <MoonStarIcon />
          ) : resolvedTheme === "pink" ? (
            <FlowerIcon />
          ) : isDarkTheme(resolvedTheme) ? (
            <MoonIcon />
          ) : (
            <SunIcon />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="light">
            <SunIcon /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon /> Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="midnight">
            <MoonStarIcon /> Midnight
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="pink">
            <FlowerIcon /> Pink
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <MonitorIcon /> System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const { user, account, signOut } = useSession();
  const connections = useQuery({
    queryKey: ["connections"],
    queryFn: () => account.connections(),
    staleTime: 60_000,
    select: (data) => data.connections,
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Account">
          <span className="flex size-6 items-center justify-center bg-muted text-[0.6875rem] font-semibold text-foreground">
            {initials(user.displayName || user.email)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate font-medium text-foreground">{user.displayName}</span>
          <span className="truncate font-normal">{user.email}</span>
        </DropdownMenuLabel>
        {(signOut ?? connections.data?.length) ? <DropdownMenuSeparator /> : null}
        {connections.data?.map((connection) => (
          <DropdownMenuItem key={connection.provider} asChild>
            <a href={connection.installUrl} target="_blank" rel="noreferrer">
              <ExternalLinkIcon />
              <span className="flex-1">Repositories</span>
              <span className="text-muted-foreground tabular-nums">{connection.repos}</span>
            </a>
          </DropdownMenuItem>
        ))}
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
  const containers = useContainersAvailable();
  const repositories = useGitLabAvailable();
  const nav = [
    ...NAV.slice(0, 2),
    ...(repositories ? [REPOSITORIES] : []),
    ...(containers ? [CONTAINERS] : []),
    ...NAV.slice(2),
  ];
  return (
    <div className="flex min-h-svh w-full min-w-0 flex-col bg-background">
      <header className="sticky top-0 z-20 h-[calc(3rem+env(safe-area-inset-top))] shrink-0 border-b bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto flex h-full w-full max-w-5xl items-center gap-1 px-4 sm:gap-2 md:px-6">
          <Link to="/" aria-label="Agent Factory" className="mr-1 flex shrink-0 items-center">
            <BrandMark />
          </Link>
          <nav aria-label="Main" className="flex items-center gap-1">
            {nav.map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} end={to === "/"} aria-label={label}>
                {({ isActive }) => (
                  <Button asChild variant="ghost" size="sm" className={navLinkClass(isActive)}>
                    <span>
                      <Icon data-icon="inline-start" />
                      <span className={cn((containers || repositories) && "hidden sm:inline")}>
                        {label}
                      </span>
                    </span>
                  </Button>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <NewTaskDialog />
            <ThemeMenu />
            <UserMenu />
          </div>
        </div>
      </header>
      <main className="flex-1 pb-[20svh]">
        <Outlet />
      </main>
    </div>
  );
}

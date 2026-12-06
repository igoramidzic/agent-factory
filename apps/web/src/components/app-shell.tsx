import { useQuery } from "@tanstack/react-query";
import {
  ExternalLinkIcon,
  FactoryIcon,
  LogOutIcon,
  MoonIcon,
  SunIcon,
  UserIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { NavLink, Outlet } from "react-router";
import { NewTaskDialog } from "@/components/new-task-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const NAV = [
  { to: "/", label: "Agents" },
  { to: "/tasks", label: "Tasks" },
];

export function AppShell() {
  const { user, account, signOut } = useSession();
  const { resolvedTheme, setTheme } = useTheme();
  const connections = useQuery({
    queryKey: ["connections"],
    queryFn: () => account.connections(),
    staleTime: 60_000,
    select: (data) => data.connections,
  });

  return (
    <div className="min-h-svh bg-muted/30">
      <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-13 max-w-6xl items-center gap-4 px-4">
          <NavLink to="/" className="flex items-center gap-2 font-semibold">
            <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <FactoryIcon className="size-4" />
            </span>
            <span className="hidden sm:inline">Agent Factory</span>
          </NavLink>
          <nav className="flex items-center gap-1">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  cn(
                    "rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            <NewTaskDialog />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Switch between light and dark"
              onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            >
              {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Account">
                  <UserIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel>
                  <span className="block truncate text-sm text-foreground">{user.displayName}</span>
                  <span className="block truncate font-normal">{user.email}</span>
                </DropdownMenuLabel>
                {connections.data?.map((connection) => (
                  <DropdownMenuItem key={connection.provider} asChild>
                    <a href={connection.installUrl} target="_blank" rel="noreferrer">
                      <ExternalLinkIcon />
                      <span>
                        Repositories on {connection.provider}
                        <span className="block text-xs text-muted-foreground">
                          {connection.repos} connected as {connection.login}
                        </span>
                      </span>
                    </a>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={signOut}>
                  <LogOutIcon /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}

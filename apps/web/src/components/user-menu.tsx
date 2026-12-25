import {
  ChevronsUpDownIcon,
  NetworkIcon,
  LogOutIcon,
  PackageOpenIcon,
  PaletteIcon,
  PlugIcon,
  SettingsIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { NotificationsMenu } from "@/components/notifications-menu";
import { ThemeSwatch } from "@/components/themes";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session";
import { isTheme, THEME_LABELS, THEME_OPTIONS } from "@/lib/theme";
import { cn } from "@/lib/utils";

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
          className="max-h-[min(26rem,100dvh-1rem)] w-48 overflow-y-auto overscroll-contain max-sm:max-h-[calc(100dvh-12rem)] max-sm:w-60"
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

/** Who is signed in, at the foot of the sidebar, and what is theirs to set. */
export function UserMenu({
  compact = false,
  onChangelog,
  onConnect,
}: {
  /** Just the initials, for the sidebar narrowed to a strip. */
  compact?: boolean;
  onChangelog: (trigger: HTMLElement | null) => void;
  onConnect: (trigger: HTMLElement | null) => void;
}) {
  const { user, signOut, analyst } = useSession();
  const [connecting, setConnecting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function connectAnalyst() {
    if (!analyst || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setConnecting(true);
    try {
      await analyst.connect(controller.signal);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setConnecting(false);
    }
  }
  const accountButton = useRef<HTMLButtonElement>(null);
  const name = user.displayName || user.email;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account"
          title={compact ? name : undefined}
          ref={accountButton}
          className={cn(
            "group/account flex min-w-0 cursor-pointer items-center gap-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-foreground/[0.06]",
            compact ? "size-8 justify-center" : "h-10 w-full px-2",
          )}
        >
          <span
            aria-hidden="true"
            className="grid size-6 shrink-0 place-items-center border border-input bg-card text-[0.625rem] font-semibold"
          >
            {initials(name)}
          </span>
          {!compact && (
            <>
              <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
              <ChevronsUpDownIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate font-medium text-foreground">{user.displayName}</span>
          <span className="truncate font-normal">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <NotificationsMenu />
        <ThemeMenu />
        <DropdownMenuItem asChild>
          <Link to="/settings">
            <SettingsIcon /> Settings
          </Link>
        </DropdownMenuItem>
        {analyst && (
          <DropdownMenuItem disabled={connecting} onSelect={() => void connectAnalyst()}>
            <NetworkIcon />
            {analyst.connected ? "Reconnect Codebase Analyst" : "Connect Codebase Analyst"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onConnect(accountButton.current)}>
          <PlugIcon /> Connect an agent
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChangelog(accountButton.current)}>
          <PackageOpenIcon /> What’s new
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

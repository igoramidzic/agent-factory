import { Command as CommandPrimitive, useCommandState } from "cmdk";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  BrainIcon,
  FoldersIcon,
  LibraryIcon,
  Columns3Icon,
  CornerDownLeftIcon,
  PackageOpenIcon,
  LogOutIcon,
  PaletteIcon,
  PuzzleIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AgentShape } from "@/components/agent-shape";
import { STATUS } from "@/components/status-badge";
import { PreviewTheme, ThemeSwatch } from "@/components/themes";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { useOpenFound } from "@/hooks/use-archive";
import { useChatSearch } from "@/hooks/use-tasks";
import { track } from "@/lib/analytics";
import { navigationCommands } from "@/lib/commands";
import { taskTarget } from "@/lib/format";
import { useSession } from "@/lib/session";
import { isDarkTheme, isTheme, THEME_LABELS, THEME_OPTIONS, type Theme } from "@/lib/theme";
import { ITEM } from "@/lib/sidebar";
import { cn, isCovered, isMac } from "@/lib/utils";

function ThemeOptions({ current, close }: { current: Theme; close: () => void }) {
  const { setTheme } = useTheme();
  const preview = useContext(PreviewTheme);
  const selected = useCommandState((state) => state.value);
  useLayoutEffect(() => {
    preview(isTheme(selected) ? selected : undefined);
    return () => preview();
  }, [preview, selected]);

  return (
    <>
      <CommandEmpty>No matching themes</CommandEmpty>
      <CommandGroup heading="Themes">
        {THEME_OPTIONS.map((name) => (
          <CommandItem
            key={name}
            value={name}
            keywords={[
              THEME_LABELS[name],
              name === "system" ? "automatic" : isDarkTheme(name) ? "dark" : "light",
            ]}
            data-checked={name === current}
            onSelect={() => {
              setTheme(name);
              close();
            }}
          >
            <ThemeSwatch theme={name} />
            {THEME_LABELS[name]}
            {name === current && <span className="sr-only"> (current)</span>}
          </CommandItem>
        ))}
      </CommandGroup>
    </>
  );
}

/** The words that were searched for. */
const Found = ({ children }: { children: string }) => (
  <mark className="bg-found text-found-foreground">{children}</mark>
);

/** A title with the place marked that has what was typed. */
function Title({ text, typed }: { text: string; typed: string }) {
  const at = typed ? text.toLowerCase().indexOf(typed.toLowerCase()) : -1;
  if (at === -1) return text;
  const end = at + typed.length;
  return (
    <>
      {text.slice(0, at)}
      <Found>{text.slice(at, end)}</Found>
      {text.slice(end)}
    </>
  );
}

interface ActionsProps {
  current: Theme;
  onTheme: () => void;
  onChangelog: () => void;
  close: () => void;
}

function Actions({ current, onTheme, onChangelog, close }: ActionsProps) {
  const { signOut, jiraDemo } = useSession();
  const navigate = useNavigate();
  const query = useCommandState((state) => state.search.trim());
  const { chats, searching, failed } = useChatSearch(query);
  const openFound = useOpenFound();

  function go(to: string) {
    close();
    void navigate(to);
  }

  function finish(action: () => void) {
    close();
    action();
  }

  // Use literal matches here. Fuzzy matches on task text can surface unrelated
  // commands (including Log out) as the default for Enter.
  const actions = [
    ...navigationCommands(go),
    ...(jiraDemo ? [{ label: "Go to Jira", icon: Columns3Icon, run: () => go("/jira") }] : []),
    {
      label: "General settings",
      keywords: ["preferences", "account"],
      icon: SettingsIcon,
      run: () => go("/settings"),
    },
    {
      label: "Manage memory",
      keywords: ["settings", "memories", "remember", "forget", "personalization"],
      icon: BrainIcon,
      run: () => go("/settings/memory"),
    },
    {
      label: "Manage skills",
      keywords: ["settings", "instructions", "slash commands", "prompts", "workflows"],
      icon: ScrollTextIcon,
      run: () => go("/settings/skills"),
    },
    {
      label: "Go to projects",
      keywords: ["manage", "repositories", "instructions", "toolchains", "environments"],
      icon: FoldersIcon,
      run: () => go("/projects"),
    },
    {
      label: "Go to artifacts",
      keywords: ["library", "documents", "files", "reports", "diagrams", "tables"],
      icon: LibraryIcon,
      run: () => go("/artifacts"),
    },
    {
      label: "Manage plugins",
      keywords: ["settings", "jira", "apps", "integrations"],
      icon: PuzzleIcon,
      run: () => go("/settings/plugins"),
    },
    {
      label: "Change theme",
      icon: PaletteIcon,
      keywords: ["appearance", "color", "dark mode", "light mode"],
      run: onTheme,
    },
    {
      label: "What’s new",
      icon: PackageOpenIcon,
      keywords: ["what's new", "changelog", "changes", "updates", "release notes", "features"],
      run: () => finish(onChangelog),
    },
    ...(signOut
      ? [
          {
            label: "Log out",
            icon: LogOutIcon,
            keywords: ["sign out", "logout", "signout"],
            run: () => finish(signOut),
          },
        ]
      : []),
  ].filter(({ label, keywords = [] }) =>
    [label, ...keywords].some((term) => term.toLowerCase().includes(query.toLowerCase())),
  );

  return (
    <>
      {actions.length > 0 && (
        <CommandGroup heading="Actions">
          {actions.map(({ label, icon: Icon, run }) => (
            <CommandItem
              key={label}
              value={label}
              onSelect={() => {
                track("Command Run", { command: label });
                run();
              }}
            >
              <Icon />
              {label}
              {run === onTheme && (
                <span className="ml-auto flex items-center gap-1 text-[0.8125rem] text-muted-foreground">
                  {THEME_LABELS[current]} <ChevronRightIcon className="size-3.5" />
                </span>
              )}
            </CommandItem>
          ))}
        </CommandGroup>
      )}
      <CommandEmpty>
        {searching ? "Searching…" : failed ? "Older chats could not be searched" : "No matches"}
      </CommandEmpty>
      {chats.length > 0 && (
        <CommandGroup heading={query ? "Chats" : "Recent chats"}>
          {(query ? chats : chats.slice(0, 3)).map((found) => {
            const { chat: task, match } = found;
            const { icon: StatusIcon, label } = STATUS[task.status];
            return (
              <CommandItem
                key={task.id}
                value={`task-${task.id}`}
                onSelect={() => {
                  track("Command Run", {
                    command: "Open chat",
                    searched: !!query,
                    in_message: !!match,
                    archived: !!task.archivedAt,
                  });
                  close();
                  openFound(found);
                }}
                className={cn(match && "items-start")}
              >
                {task.agent ? (
                  // Inside a span, so the item does not paint the shape in its own colour.
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    <AgentShape chatId={task.agent.parentId} ordinal={task.agent.ordinal} />
                  </span>
                ) : (
                  <StatusIcon />
                )}
                <span className="sr-only">{task.agent ? `Sub-agent, ${label}` : label}</span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="flex min-w-0 items-baseline gap-3">
                    <span className="truncate">
                      <Title text={task.title} typed={query} />
                    </span>
                    <span className="ml-auto hidden max-w-[45%] shrink-0 truncate text-[0.8125rem] text-muted-foreground sm:block">
                      {taskTarget(task)}
                    </span>
                    {task.archivedAt && (
                      <span className="shrink-0 text-[0.8125rem] text-muted-foreground max-sm:ml-auto">
                        Archived
                      </span>
                    )}
                  </span>
                  {match && (
                    <span className="line-clamp-2 text-muted-foreground wrap-anywhere">
                      {match.before}
                      <Found>{match.text}</Found>
                      {match.after}
                    </span>
                  )}
                </span>
              </CommandItem>
            );
          })}
        </CommandGroup>
      )}
    </>
  );
}

export function CommandPalette({
  open,
  onOpenChange: setOpen,
  onChangelog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChangelog: (trigger: HTMLElement | null) => void;
}) {
  const searchButton = useRef<HTMLButtonElement>(null);
  // Keep the current level while the dialog is closed, until Back or a fresh session.
  const [themes, setThemes] = useState(false);
  const { theme } = useTheme();
  const current = isTheme(theme) ? theme : "system";
  const previousFocus = useRef<HTMLElement | null>(null);
  /** A command whose window takes the focus, run once the palette has let go of it. */
  const next = useRef<(() => void) | null>(null);
  const close = () => setOpen(false);
  const back = () => setThemes(false);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      if (!open && isCovered()) return;
      event.preventDefault();
      if (event.repeat) return;
      if (!open && document.activeElement instanceof HTMLElement)
        previousFocus.current = document.activeElement;
      setOpen(!open);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open, setOpen]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          ref={searchButton}
          aria-label="Search chats and commands"
          aria-keyshortcuts="Meta+K Control+K"
          className={cn(ITEM, "group/search")}
        >
          <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Search</span>
          <kbd className="shrink-0 font-sans text-[0.75rem] text-muted-foreground opacity-0 group-hover/search:opacity-100 group-focus-visible/search:opacity-100 max-sm:hidden">
            {isMac() ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        // Unmount cmdk immediately so even a quick reopen starts with an empty search.
        className="overflow-hidden [--top:max(1rem,env(safe-area-inset-top))] sm:[--top:min(16dvh,8rem)] p-0 shadow-2xl sm:max-w-xl motion-reduce:animate-none data-closed:animate-none!"
        onEscapeKeyDown={(event) => {
          if (themes) {
            event.preventDefault();
            back();
          }
        }}
        onCloseAutoFocus={(event) => {
          if (next.current) {
            event.preventDefault();
            next.current();
          } else if (previousFocus.current?.isConnected) {
            event.preventDefault();
            previousFocus.current.focus({ preventScroll: true });
          }
          previousFocus.current = null;
          next.current = null;
        }}
      >
        <DialogTitle className="sr-only">{themes ? "Change theme" : "Command palette"}</DialogTitle>
        <DialogDescription className="sr-only">
          Use the arrow keys to navigate and Enter to select.
        </DialogDescription>
        <Command
          key={themes ? "themes" : "actions"}
          label={themes ? "Choose a theme" : "Search chats and commands"}
          loop
          vimBindings={false}
          shouldFilter={themes}
          defaultValue={themes && current !== THEME_OPTIONS[0] ? current : undefined}
          onKeyDown={(event) => {
            if (
              themes &&
              !event.nativeEvent.isComposing &&
              event.key === "Backspace" &&
              event.target instanceof HTMLInputElement &&
              !event.target.value
            ) {
              event.preventDefault();
              back();
            }
          }}
        >
          <div className="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:gap-3 sm:px-4">
            {themes ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Back to commands"
                className="-ml-1.5"
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
                onClick={back}
              >
                <ArrowLeftIcon />
              </Button>
            ) : (
              <SearchIcon className="size-4.5 text-muted-foreground" />
            )}
            <CommandPrimitive.Input
              autoFocus
              maxLength={200}
              placeholder={themes ? "Choose a theme…" : "Search chats or commands…"}
              className="min-w-0 flex-1 text-sm outline-none placeholder:text-muted-foreground max-[360px]:placeholder:text-xs"
            />
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="-mr-1.5 text-muted-foreground"
                aria-label="Close"
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
              >
                <XIcon />
              </Button>
            </DialogClose>
          </div>
          <CommandList className="max-h-[min(75dvh-6rem,26rem)] scroll-py-1.5 p-1.5">
            {themes ? (
              <ThemeOptions current={current} close={close} />
            ) : (
              <Actions
                current={current}
                onTheme={() => setThemes(true)}
                onChangelog={() => {
                  const prior = previousFocus.current;
                  const trigger = prior && prior !== document.body ? prior : searchButton.current;
                  next.current = () => onChangelog(trigger);
                }}
                close={close}
              />
            )}
          </CommandList>
          <div
            aria-hidden="true"
            className="hidden h-10 shrink-0 items-center justify-end gap-4 border-t bg-muted/30 px-4 text-[0.75rem] text-muted-foreground sm:flex [&_kbd]:h-4.5 [&_kbd]:border [&_kbd]:bg-popover [&_kbd]:text-[0.6875rem]"
          >
            <span className="flex items-center gap-1">
              <Kbd>
                <ArrowUpIcon />
              </Kbd>
              <Kbd>
                <ArrowDownIcon />
              </Kbd>{" "}
              {themes ? "Preview" : "Navigate"}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>
                <CornerDownLeftIcon />
              </Kbd>{" "}
              {themes ? "Apply" : "Select"}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Esc</Kbd> {themes ? "Back" : "Close"}
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

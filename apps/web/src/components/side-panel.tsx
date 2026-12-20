import {
  CloudIcon,
  FileDiffIcon,
  FileTextIcon,
  Maximize2Icon,
  Minimize2Icon,
  MessageCircleIcon,
  PanelRightIcon,
  PlusIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** What the panel beside a chat can show. Each opens as a tab. */
export const PANEL_TOOLS = [
  { id: "changes", label: "Changes", hint: "Review the chat's code changes", icon: FileDiffIcon },
  {
    id: "side-chat",
    label: "Side chat",
    hint: "Ask a question without interrupting the task",
    icon: MessageCircleIcon,
  },
] as const satisfies readonly { id: string; label: string; hint: string; icon: LucideIcon }[];
export type PanelTab = (typeof PANEL_TOOLS)[number]["id"];

/**
 * The panel beside a chat. It opens on what it can show. Whatever is picked becomes a tab
 * along the top, beside the controls that fill the window with the panel or put it away.
 */
export function SidePanel({
  tab,
  sideChatAvailable,
  sourceLabel,
  environment = false,
  onTab,
  full,
  onFull,
  onClose,
  children,
}: {
  /** The open tab. Without one, the panel lists what it can show. */
  tab: PanelTab | null;
  sideChatAvailable?: boolean;
  sourceLabel?: string;
  environment?: boolean;
  onTab: (tab: PanelTab | null) => void;
  full: boolean;
  onFull: (full: boolean) => void;
  onClose: () => void;
  /** What the open tab shows. */
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  // Escape steps back, unless a menu or dialog took it, or someone is writing a message.
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const typing =
      event.target instanceof HTMLTextAreaElement && !panel.current?.contains(event.target);
    if (event.key !== "Escape" || event.defaultPrevented || typing) return;
    event.preventDefault();
    if (full) onFull(false);
    else onClose();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);
  const tools = PANEL_TOOLS.filter((tool) => tool.id !== "side-chat" || sideChatAvailable);
  const picked: { id: string; label: string; icon: LucideIcon }[] = sourceLabel
    ? [{ id: "source", label: sourceLabel, icon: FileTextIcon }]
    : environment
      ? [{ id: "environment", label: "Environment", icon: CloudIcon }]
      : tools.filter((tool) => tool.id === tab);
  // With nothing picked, the panel is a new tab of its own: closing it puts the panel away.
  const tabs = picked.length
    ? picked.map((open) => ({
        ...open,
        closeLabel: `Close ${open.label} tab`,
        close: () => {
          if (!environment) onTab(null);
          onClose();
        },
      }))
    : [
        {
          id: "new",
          label: "New tab",
          icon: PlusIcon,
          closeLabel: "Close new tab",
          close: onClose,
        },
      ];
  return (
    <section
      ref={panel}
      aria-label="Side panel"
      className="@container flex h-full flex-col overflow-hidden bg-background text-xs"
    >
      {/* As tall as the bar over the chat, so their lines meet. */}
      <header className="box-content flex min-h-12 shrink-0 items-center gap-1 border-b border-input px-2">
        <div role="tablist" aria-label="Open tools" className="flex min-w-0 items-center gap-1">
          {tabs.map(({ id, label, icon: Icon, closeLabel, close }) => (
            <div key={id} className="group flex h-8 min-w-0 items-center bg-muted pr-1">
              <button
                type="button"
                role="tab"
                aria-selected
                className="flex h-full min-w-0 cursor-default items-center gap-2 pr-2 pl-2.5 font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                <span title={label} className="truncate">
                  {label}
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={closeLabel}
                title="Close tab"
                className="text-muted-foreground"
                onClick={close}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
        {!environment && picked.length > 0 && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="New tab"
                title="New tab"
                className="shrink-0 text-muted-foreground"
              >
                <PlusIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              {tools.map(({ id, label, hint, icon: Icon }) => (
                <DropdownMenuItem key={id} onSelect={() => onTab(id)}>
                  <Icon />
                  <span className="grid">
                    {label}
                    <span className="text-muted-foreground">{hint}</span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="max-lg:hidden"
            aria-label={full ? "Restore panel" : "Maximize panel"}
            title={full ? "Restore" : "Maximize"}
            onClick={() => onFull(!full)}
          >
            {full ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Hide panel"
            title="Hide panel"
            onClick={onClose}
          >
            <PanelRightIcon />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1">
        {tab || sourceLabel || environment ? (
          children
        ) : (
          <div className="flex h-full overflow-y-auto p-6">
            <div className="m-auto w-full max-w-72">
              <h2 id="panel-tools" className="mb-2 px-3 font-medium text-muted-foreground">
                Tools
              </h2>
              <ul aria-labelledby="panel-tools" className="flex flex-col">
                {tools.map(({ id, label, hint, icon: Icon }) => (
                  <li key={id}>
                    <button
                      type="button"
                      title={hint}
                      onClick={() => onTab(id)}
                      className={cn(
                        "flex min-h-10 w-full cursor-pointer items-center gap-2 px-3 text-left text-sm outline-none",
                        "hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring",
                      )}
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0" />
                      {label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

import {
  BotIcon,
  FileDiffIcon,
  GitPullRequestIcon,
  Maximize2Icon,
  Minimize2Icon,
  MessageCircleIcon,
  PanelRightIcon,
  PlusIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import type { DocumentRef } from "@af/core/api-contract";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { ChatMark, GroupMark } from "@/components/chat-mark";
import { documentIcon } from "@/components/documents";
import { Button } from "@/components/ui/button";
import { CHAT_STATE_LABEL, type ChatState } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

/** What the panel beside a chat can show. Each opens as a tab. */
export const PANEL_TOOLS = [
  { id: "changes", label: "Changes", hint: "Review the chat's code changes", icon: FileDiffIcon },
  {
    id: "requests",
    label: "Requests",
    hint: "Browse the repository's requests",
    icon: GitPullRequestIcon,
  },
  {
    id: "side-chat",
    label: "Side chat",
    hint: "Ask a question without interrupting the task",
    icon: MessageCircleIcon,
  },
  {
    id: "sub-agents",
    label: "Sub-agents",
    hint: "Read what the chat's sub-agents did",
    icon: BotIcon,
  },
] as const satisfies readonly { id: string; label: string; hint: string; icon: LucideIcon }[];
export type PanelTool = (typeof PANEL_TOOLS)[number]["id"];

export type SidePanelTab = {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Shown as a dot, for a side chat with something new. */
  state?: ChatState | undefined;
};
export const NEW_TAB_ICON = PlusIcon;

/**
 * The panel beside a chat. Each thing it shows is a tab along the top, beside the controls
 * that open a new tab, fill the window with the panel or put it away.
 */
export function SidePanel({
  tabs,
  active,
  onSelect,
  onCloseTab,
  onNewTab,
  newTabState,
  full,
  onFull,
  onClose,
  children,
}: {
  tabs: SidePanelTab[];
  /** The id of the tab shown. */
  active: string;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  /** Without it, no other tab can be opened. */
  onNewTab?: (() => void) | undefined;
  /** Shown as a dot, for side chats that a new tab lists but none has open. */
  newTabState?: ChatState | undefined;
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
      event.target instanceof HTMLElement &&
      !!event.target.closest("textarea,[role=textbox]") &&
      !panel.current?.contains(event.target);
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
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);
  const blank = tabs.find((tab) => tab.id === active)?.icon === NEW_TAB_ICON;
  return (
    <section
      ref={panel}
      aria-label="Side panel"
      className="@container flex h-full flex-col overflow-hidden bg-background text-xs"
    >
      {/* As tall as the bar over the chat, so their lines meet. */}
      <header className="box-content flex min-h-12 shrink-0 items-center gap-1 border-b border-input px-2">
        <div
          ref={strip}
          role="tablist"
          aria-label="Open tools"
          className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map(({ id, label, icon: Icon, state }) => {
            const selected = id === active;
            return (
              <div
                key={id}
                // A middle click closes a tab, as it does in browsers and editors.
                onMouseDown={(event) => {
                  // Keeps the middle button from starting autoscroll.
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  onCloseTab(id);
                }}
                className={cn(
                  "group flex h-8 w-44 shrink-0 items-center pr-1",
                  selected ? "bg-muted" : "text-muted-foreground hover:bg-muted/60",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onSelect(id)}
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center gap-2 pr-2 pl-2.5 outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    selected
                      ? "cursor-default font-medium"
                      : "cursor-pointer hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span title={label} className="min-w-0 flex-1 truncate text-left">
                    {label}
                  </span>
                  <GroupMark state={state} />
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Close ${label === "New tab" ? "new tab" : label + " tab"}`}
                  title="Close tab"
                  className="text-muted-foreground"
                  onClick={() => onCloseTab(id)}
                >
                  <XIcon />
                </Button>
              </div>
            );
          })}
        </div>
        {onNewTab && !blank && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={
              newTabState ? `New tab, side chat: ${CHAT_STATE_LABEL[newTabState]}` : "New tab"
            }
            title="New tab"
            className="relative shrink-0 text-muted-foreground"
            onClick={onNewTab}
          >
            <PlusIcon />
            {newTabState && <ChatMark state={newTabState} className="absolute top-0 right-0" />}
          </Button>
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
      <div role="tabpanel" className="min-h-0 flex-1">
        {children}
      </div>
    </section>
  );
}

/** A new tab lists what it can become: a tool, a document, or a side chat started before. */
export function NewTab({
  tools,
  chats,
  documents,
  onTool,
  onChat,
  onDocument,
}: {
  tools: readonly { id: PanelTool; label: string; hint: string; icon: LucideIcon }[];
  chats?: readonly { id: string; title: string; state?: ChatState | undefined }[] | undefined;
  documents: readonly DocumentRef[];
  onTool: (tool: PanelTool) => void;
  onChat: (chatId: string) => void;
  onDocument: (documentId: string) => void;
}) {
  const item = cn(
    "flex min-h-10 w-full cursor-pointer items-center gap-2 px-3 text-left text-sm outline-none",
    "hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring",
  );
  return (
    <div className="panel-scroll flex h-full overflow-y-auto px-6 pt-6">
      <div className="m-auto grid w-full max-w-72 grid-cols-1 gap-6">
        <div>
          <h2 id="panel-tools" className="mb-2 px-3 font-medium text-muted-foreground">
            Tools
          </h2>
          <ul aria-labelledby="panel-tools" className="flex flex-col">
            {tools.map(({ id, label, hint, icon: Icon }) => (
              <li key={id}>
                <button type="button" title={hint} onClick={() => onTool(id)} className={item}>
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </div>
        {documents.length > 0 && (
          <div>
            <h2 id="panel-documents" className="mb-2 px-3 font-medium text-muted-foreground">
              Documents
            </h2>
            <ul aria-labelledby="panel-documents" className="flex flex-col">
              {documents.map(({ id, name, title }) => {
                const Icon = documentIcon(name);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      title={`${title} (${name})`}
                      onClick={() => onDocument(id)}
                      className={item}
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {!!chats?.length && (
          <div>
            <h2 id="panel-side-chats" className="mb-2 px-3 font-medium text-muted-foreground">
              Side chats
            </h2>
            <ul aria-labelledby="panel-side-chats" className="flex flex-col">
              {chats.map(({ id, title, state }) => (
                <li key={id}>
                  <button type="button" title={title} onClick={() => onChat(id)} className={item}>
                    <MessageCircleIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="chat-title min-w-0 flex-1 whitespace-nowrap">{title}</span>
                    <GroupMark state={state} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

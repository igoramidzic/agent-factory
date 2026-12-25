import { TASK_TITLE_LIMIT, type CatalogResponse, type TaskDto } from "@af/core/api-contract";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  FolderIcon,
  FoldersIcon,
  EllipsisIcon,
  EyeIcon,
  PencilIcon,
  PlusIcon,
  ArrowDownUpIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  GitPullRequestIcon,
  PanelLeftCloseIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Link, NavLink, useMatch, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useArchive } from "@/hooks/use-archive";
import { ARRIVING, useArrivals } from "@/hooks/use-arrivals";
import { useProjectList } from "@/hooks/use-projects";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { BrandMark } from "@/components/layout/brand-mark";
import { useComposerProjectId } from "@/components/composer-dock";
import { AgentShape } from "@/components/agent-shape";
import { ProjectDialog } from "@/components/projects";
import { ChatMark, GroupMark, UNREAD_DOT } from "@/components/chat-mark";
import { LoadMore } from "@/components/load-more";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAllTasks } from "@/hooks/use-tasks";
import { AGENT_PARAM, agentsSummary, chatPath } from "@/lib/agents";
import { markSeen, markUnread, useSeenResults } from "@/lib/seen-results";
import { projectChoices, projectsAvailable } from "@/lib/projects";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { SETTINGS_SECTIONS } from "@/lib/settings";
import { isActive } from "@/lib/task-list";
import { applyTaskChange, pageRows } from "@/lib/task-updates";
import {
  agentsFoldKey,
  CHAT_STATE_LABEL,
  chatState,
  PROJECTS_SECTION,
  foldedState,
  nestAgents,
  OTHER_SECTION,
  pressingState,
  sidebarChats,
  type ChatGroup,
  type ChatSort,
  type ChatState,
  type SidebarPrefs,
} from "@/lib/sidebar";
import { cn, reducedMotion } from "@/lib/utils";

/** Number of chats shown per project before expanding the group. */
const LISTED = 5;

const SURFACE = "bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]";

/** A row of the sidebar: a link or a button, full width, with its icon in front. */
const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
/** The page that is open: raised, with a bar on its leading edge. */
const CURRENT =
  "aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:shadow-[inset_2px_0_0_var(--foreground)]";
/** A row that answers to the pointer as a whole, and is marked while it holds the open page. */
const ROW =
  "group/row min-w-0 hover:bg-foreground/[0.06] has-[[aria-current]]:bg-foreground/[0.08] has-[[aria-current]]:shadow-[inset_2px_0_0_var(--foreground)]";
const CHAT_ROW = `${ROW} flex items-center`;
/** A section's name, quieter than what it lists. */
const HEADING = "text-[0.75rem] font-medium text-muted-foreground";
/**
 * Holds a control that shows on a row only while the row is pointed at, reached with the
 * keyboard or has its menu open. It takes no room until then, and then stands where the row's
 * dot was. The focus a click leaves behind does not count, or the dot would stay away.
 */
const ON_HOVER =
  "flex w-0 shrink-0 items-center overflow-hidden opacity-0 group-hover/row:mr-0.5 group-hover/row:w-7 group-hover/row:opacity-100 group-has-[:focus-visible]/row:mr-0.5 group-has-[:focus-visible]/row:w-7 group-has-[:focus-visible]/row:opacity-100 group-has-[[data-state=open]]/row:mr-0.5 group-has-[[data-state=open]]/row:w-7 group-has-[[data-state=open]]/row:opacity-100 [@media(hover:none)]:mr-0.5 [@media(hover:none)]:w-7 [@media(hover:none)]:opacity-100";
/** Takes a row's dot away while a control shows in its place. Touch screens show both. */
const SWAPPED =
  "group-hover/row:hidden [@media(hover:hover)]:group-has-[:focus-visible]/row:hidden [@media(hover:hover)]:group-has-[[data-state=open]]/row:hidden";

/** Starts a row's text under its project's name, past the icon in front of it. */
const UNDER_NAME = "pl-7.5";
/** Starts a sub-agent's row a step in from the chat that started it. */
const UNDER_CHAT = "pl-5";
const UNDER_NAMED_CHAT = "pl-10.5";

/** Said in place of a list that has nothing in it. */
const EMPTY = "flex h-8 items-center px-2 text-[0.8125rem] text-muted-foreground";

/** How wide the options button opens on a row, which the title makes room for. */
const OPTIONS_WIDTH = 24;
/** Pixels a scrolling title moves each second. */
const SCROLL_SPEED = 32;

/** Where a title starts to fade before the end of the space it has, in pixels. Matches index.css. */
const CHAT_FADE = 24;

/**
 * A chat's title fades out at its end instead of being cut off. While its row is pointed at, a
 * title that does not fit scrolls to its end and back.
 */
function ChatTitle({ title, hovered }: { title: string; hovered: boolean }) {
  const clip = useRef<HTMLSpanElement>(null);
  const [duration, setDuration] = useState<number>();
  useLayoutEffect(() => {
    const box = clip.current;
    if (!hovered || !box || reducedMotion()) return setDuration(undefined);
    // Measured before the options button opens, so its width is counted in.
    const room = box.clientWidth - OPTIONS_WIDTH - CHAT_FADE;
    const hidden = box.scrollWidth - room;
    // The moving takes 70% of each pass, the rest is a pause at either end.
    setDuration(box.scrollWidth > room ? Math.max(2.5, hidden / SCROLL_SPEED / 0.7) : undefined);
  }, [hovered, title]);
  return (
    <span ref={clip} className="chat-title min-w-0 flex-1">
      <span
        className={cn("block w-max", duration && "animate-chat-title")}
        style={duration ? { animationDuration: `${duration}s` } : undefined}
      >
        <TaskTitle title={title} className="block whitespace-nowrap" />
      </span>
    </span>
  );
}

/** Takes the title's place in its row. Enter or leaving it saves, Escape does not. */
function RenameInput({ title, onDone }: { title: string; onDone: (title?: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  // Closing the box after Enter or Escape can blur it too, which must not count again.
  const done = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = input.current?.value.replace(/\s+/g, " ").trim();
    onDone(save && next && next !== title ? next : undefined);
  };
  return (
    <input
      ref={input}
      aria-label={`Rename ${title}`}
      autoComplete="off"
      data-1p-ignore
      data-lpignore="true"
      defaultValue={title}
      maxLength={TASK_TITLE_LIMIT}
      className="h-full min-w-0 flex-1 bg-transparent p-0 outline-none"
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        // Enter and Escape belong to the input method while it is composing.
        if (event.nativeEvent.isComposing) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        finish(event.key === "Enter");
      }}
    />
  );
}

/** What can be done with a chat from its row. The letters work while the menu is open. */
function ChatOptions({
  title,
  unread,
  onRename,
  onUnread,
  onArchive,
}: {
  title: string;
  unread: boolean;
  onRename: () => void;
  /** Undefined while there is no result to read, null for a chat that is never unread. */
  onUnread: ((unread: boolean) => void) | null | undefined;
  onArchive: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  // The rename box takes the focus the menu would otherwise hand back to its button.
  const renaming = useRef(false);
  const rename = () => {
    renaming.current = true;
    onRename();
  };
  const toggleUnread = onUnread ? () => onUnread(!unread) : undefined;
  const shortcuts: Record<string, (() => void) | undefined> = {
    r: rename,
    u: toggleUnread,
    a: onArchive,
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (!Object.hasOwn(shortcuts, key)) return;
    // Instead of the menu's own jump to the item starting with this letter.
    event.preventDefault();
    const run = shortcuts[key];
    if (!run || event.repeat) return;
    setOpen(false);
    run();
  };
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Options for ${title}`}
          title="Options"
          className={cn(
            "grid h-6 w-0 shrink-0 cursor-pointer place-items-center overflow-hidden text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
            "group-hover/row:mr-1 group-hover/row:w-6 group-hover/row:opacity-100 group-has-[:focus-visible]/row:mr-1 group-has-[:focus-visible]/row:w-6 group-has-[:focus-visible]/row:opacity-100 data-[state=open]:mr-1 data-[state=open]:w-6 data-[state=open]:text-foreground data-[state=open]:opacity-100 [@media(hover:none)]:mr-1 [@media(hover:none)]:w-6 [@media(hover:none)]:opacity-100",
          )}
        >
          <EllipsisIcon aria-hidden="true" className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-48"
        onKeyDown={onKeyDown}
        onCloseAutoFocus={(event) => {
          if (renaming.current) event.preventDefault();
        }}
      >
        <DropdownMenuItem aria-keyshortcuts="R" onSelect={rename}>
          <PencilIcon />
          Rename
          <DropdownMenuShortcut aria-hidden="true">R</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {onUnread !== null && (
          <>
            <DropdownMenuItem
              aria-keyshortcuts="U"
              disabled={!toggleUnread}
              onSelect={toggleUnread}
            >
              <EyeIcon />
              {unread ? "Mark as read" : "Mark as unread"}
              <DropdownMenuShortcut aria-hidden="true">U</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem aria-keyshortcuts="A" disabled={!onArchive} onSelect={onArchive}>
          <ArchiveIcon />
          Archive
          <DropdownMenuShortcut aria-hidden="true">A</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A chat's sub-agents, as the line under its title that folds them away. */
interface AgentsToggle {
  /** How many there are, and how many are still at work. */
  summary: string;
  /** Whether any of them is at work right now. */
  working: boolean;
  open: boolean;
  onToggle: () => void;
}

function ChatRow({
  task,
  state,
  open,
  marked = false,
  nested = false,
  under = false,
  agents,
  example = false,
  onArchive,
}: {
  task: TaskDto;
  state: ChatState;
  open: boolean;
  /** One of its sub-agents is the open chat, folded away under it. Or, for a sub-agent, it is
   * the one shown beside the open chat. */
  marked?: boolean;
  /** Listed under a project. */
  nested?: boolean;
  /** A sub-agent listed under the chat that started it. */
  under?: boolean;
  agents?: AgentsToggle | undefined;
  /** Made up, to show how a row looks: there is nothing to rename, mark or archive. */
  example?: boolean;
  onArchive?: (() => void) | undefined;
}) {
  const { client, user } = useSession();
  const queryClient = useQueryClient();
  const unread = state === "new-result" || state === "new-failure";
  const loud = state === "needs-you" || unread;
  const [hovered, setHovered] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // Shown until the list has the new title, so the old one never flashes back.
  const [renamed, setRenamed] = useState<string>();
  useEffect(() => setRenamed(undefined), [task.title]);
  const title = renamed ?? task.title;
  const rename = useMutation({
    mutationFn: (title: string) => client.renameTask(task.id, title),
    onSuccess: (task) => applyTaskChange(queryClient, { kind: "upsert", task }),
    onError: (error) => {
      setRenamed(undefined);
      toast.error(errorMessage(error));
    },
  });
  // Only a finished result can be read or not: the other states speak for themselves.
  const readable = task.mine && task.finishedAt && ["completed", "failed"].includes(task.status);
  // A sub-agent wears its shape wherever it is listed. The shape fades while it works, so a
  // dot is left for what needs a look: a question or a failure.
  const agent = task.agent;
  const dotted = !agent || (state !== "working" && state !== "queued");
  const indent = under ? (nested ? UNDER_NAMED_CHAT : UNDER_CHAT) : nested && UNDER_NAME;
  const shape = agent && (
    <AgentShape
      chatId={agent.parentId}
      ordinal={agent.ordinal}
      working={task.status === "running"}
    />
  );
  return (
    <div
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className={cn(
        ROW,
        "has-[[data-state=open]]:bg-foreground/[0.06]",
        // The link that marks the open chat is away while its title is edited.
        renaming &&
          (open
            ? "bg-foreground/[0.08] shadow-[inset_2px_0_0_var(--foreground)]"
            : "bg-foreground/[0.06]"),
      )}
    >
      <div className="flex min-w-0 items-center">
        {renaming ? (
          <div
            className={cn(
              ITEM,
              "cursor-text text-[0.8125rem] hover:bg-transparent",
              (loud || open) && "font-medium",
              loud ? "text-foreground" : "text-foreground/80",
              indent,
            )}
          >
            {shape}
            <span className={"flex h-full min-w-0 flex-1"}>
              <RenameInput
                title={title}
                onDone={(next) => {
                  setRenaming(false);
                  if (!next) return;
                  setRenamed(next);
                  rename.mutate(next);
                }}
              />
            </span>
          </div>
        ) : (
          <>
            <Link
              to={chatPath(task)}
              title={title}
              aria-current={open ? "page" : marked ? "true" : undefined}
              className={cn(
                ITEM,
                "text-[0.8125rem] hover:bg-transparent aria-[current]:font-medium",
                loud ? "font-medium text-foreground" : "text-foreground/80",
                indent,
              )}
              // The open chat's page does not load again, so it would stay unread.
              onClick={() => open && unread && markSeen(user.id, [task])}
            >
              {shape}
              <ChatTitle key={task.id} title={title} hovered={hovered} />
              <span className="sr-only">, {CHAT_STATE_LABEL[state]}</span>
              {dotted && <ChatMark state={state} className={cn(!example && SWAPPED)} />}
            </Link>
            {!example && (
              <ChatOptions
                title={title}
                unread={unread}
                onRename={() => setRenaming(true)}
                onUnread={
                  agent
                    ? null
                    : readable
                      ? (unread) =>
                          unread ? markUnread(user.id, task.id) : markSeen(user.id, [task])
                      : undefined
                }
                onArchive={onArchive}
              />
            )}
          </>
        )}
      </div>
      {agents && (
        <button
          type="button"
          aria-expanded={agents.open}
          // Which chat it folds, since every one with sub-agents has such a button.
          aria-label={`${title}: ${agents.summary}`}
          className={cn(
            // Tucked up under the title, into the room the row leaves below it.
            "-mt-1.5 flex h-5.5 w-full min-w-0 cursor-pointer items-start gap-1 px-2 text-left text-[0.75rem]/4 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
            nested && UNDER_NAME,
          )}
          onClick={agents.onToggle}
        >
          <span className={cn("min-w-0 truncate", agents.working && "shimmer")}>
            {agents.summary}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "mt-0.5 size-3 shrink-0 motion-safe:transition-transform",
              !agents.open && "-rotate-90",
            )}
          />
        </button>
      )}
    </div>
  );
}

/** What the sidebar knows of every chat it lists, to draw any one of them. */
interface Listing {
  states: ReadonlyMap<string, ChatState>;
  /** The sub-agents each chat started, oldest first. */
  agents: ReadonlyMap<string, readonly TaskDto[]>;
  folded: readonly string[];
  onFold: (key: string) => void;
  openId: string | undefined;
  /** The sub-agent shown beside the open chat. */
  shownAgent?: string | undefined;
  /** Archives a chat. Left out where the chats are made up. */
  onArchive?: ((task: TaskDto) => void) | undefined;
}

/**
 * A chat as the sidebar lists it, with the sub-agents it started a step in under it. They
 * fold away under their chat, which then says what the most pressing of them needs.
 */
export function ChatFamily({
  task,
  nested = false,
  listing,
}: {
  task: TaskDto;
  /** Listed under a project. */
  nested?: boolean;
  listing: Listing;
}) {
  const { states, folded, onFold, openId, shownAgent, onArchive } = listing;
  const agents = listing.agents.get(task.id) ?? [];
  const example = !onArchive;
  const archive = (chat: TaskDto) => (onArchive ? archiveFor(chat, onArchive) : undefined);
  const key = agentsFoldKey(task.id);
  const shown = !folded.includes(key);
  const own = states.get(task.id) ?? "done";
  const arrival = useArrivals(agents.map((agent) => agent.id));
  return (
    <li className="min-w-0">
      <ChatRow
        task={task}
        state={shown ? own : foldedState(own, statesOf(agents, states))}
        open={task.id === openId}
        marked={!shown && agents.some((agent) => agent.id === openId)}
        nested={nested}
        example={example}
        onArchive={archive(task)}
        agents={
          agents.length
            ? {
                summary: agentsSummary(agents),
                working: agents.some((agent) => agent.status === "running"),
                open: shown,
                onToggle: () => onFold(key),
              }
            : undefined
        }
      />
      {agents.length > 0 && (
        <Fold open={shown}>
          <ul aria-label={`Sub-agents of ${task.title}`}>
            {agents.map((agent) => {
              // Several can be started at once. Each still takes its place in turn.
              const { arriving, props } = arrival(agent.id);
              return (
                <li key={agent.id} className={cn("min-w-0", arriving && ARRIVING)} {...props}>
                  <ChatRow
                    task={agent}
                    state={states.get(agent.id) ?? "done"}
                    open={agent.id === openId}
                    marked={task.id === openId && agent.id === shownAgent}
                    nested={nested}
                    under
                    example={example}
                    onArchive={archive(agent)}
                  />
                </li>
              );
            })}
          </ul>
        </Fold>
      )}
    </li>
  );
}

/** Folds what it holds away, sliding it shut, and keeps it out of reach while shut. */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "grid motion-safe:transition-[grid-template-rows,opacity] motion-safe:duration-300 motion-safe:ease-panel",
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden" inert={!open} aria-hidden={!open || undefined}>
        {children}
      </div>
    </div>
  );
}

function ProjectFolder({
  group,
  current,
  catalog,
  folded,
  onFold,
  listing,
}: {
  group: ChatGroup;
  current: boolean;
  catalog: CatalogResponse | undefined;
  folded: boolean;
  onFold: () => void;
  listing: Listing;
}) {
  const [all, setAll] = useState(false);
  const { states, agents, openId } = listing;
  // The open chat is always listed, as is the chat whose sub-agent it is.
  const holdsOpen = (task: TaskDto) =>
    task.id === openId || !!agents.get(task.id)?.some((agent) => agent.id === openId);
  // One more than the limit is listed too, not hidden behind a button.
  const listed =
    all || group.tasks.length <= LISTED + 1 || group.tasks.slice(LISTED).some(holdsOpen)
      ? group.tasks
      : group.tasks.slice(0, LISTED);
  // A folded project still says what is going on in it.
  const mark = folded
    ? pressingState(statesOf(withAgents(group.tasks, agents), states))
    : undefined;
  const { name = "Project", project } = group;
  const navigate = useNavigate();
  const startable =
    project && catalog && projectChoices(project, catalog).every((repo) => repo.slug);
  return (
    <li className="min-w-0">
      <div className={CHAT_ROW}>
        <button
          type="button"
          aria-current={current ? "page" : undefined}
          aria-expanded={!folded}
          title={name}
          className={cn(
            ITEM,
            "flex-1 text-[0.8125rem] text-foreground/80 hover:bg-transparent aria-[current]:font-medium",
          )}
          onClick={onFold}
        >
          <FolderIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <GroupMark state={mark} className={cn(startable && SWAPPED)} />
        </button>
        {startable && (
          <div className={ON_HOVER}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="cursor-pointer text-muted-foreground transition-none"
              aria-label={`New chat in ${name}`}
              title={`New chat in ${name}`}
              onClick={() => void navigate("/", { state: { newChatProject: project.id } })}
            >
              <SquarePenIcon aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
      <Fold open={!folded}>
        {group.tasks.length ? (
          <ul aria-label={name}>
            {listed.map((task) => (
              <ChatFamily key={task.id} task={task} nested listing={listing} />
            ))}
            {listed.length < group.tasks.length && (
              <li>
                <button
                  type="button"
                  className={cn(ITEM, UNDER_NAME, "text-[0.75rem] text-muted-foreground")}
                  onClick={() => setAll(true)}
                >
                  Show {group.tasks.length - listed.length} more
                </button>
              </li>
            )}
          </ul>
        ) : (
          <p className={cn(EMPTY, UNDER_NAME)}>No chats</p>
        )}
      </Fold>
    </li>
  );
}

const statesOf = (tasks: readonly TaskDto[], states: ReadonlyMap<string, ChatState>) =>
  tasks.map((task) => states.get(task.id) ?? "done");

/** Chats, each followed by the sub-agents it started. */
const withAgents = (tasks: readonly TaskDto[], agents: Listing["agents"]) =>
  tasks.flatMap((task) => [task, ...(agents.get(task.id) ?? [])]);

/** A row's archive action, where the chat can be archived now. */
const archiveFor = (task: TaskDto, onArchive: (task: TaskDto) => void) =>
  !isActive(task) ? () => onArchive(task) : undefined;

/** A section's heading, which folds it away. */
function SectionToggle({
  id,
  open,
  onFold,
  state,
  children,
}: {
  id: string;
  open: boolean;
  onFold: () => void;
  /** The most pressing state among its chats, shown while they are folded away. */
  state: ChatState | undefined;
  children: ReactNode;
}) {
  return (
    <h2 id={id} className="min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-1 px-2 outline-none group-hover/row:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
          HEADING,
        )}
        onClick={onFold}
      >
        {children}
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("mr-auto size-3 motion-safe:transition-transform", !open && "-rotate-90")}
        />
        {!open && <GroupMark state={state} className={SWAPPED} />}
      </button>
    </h2>
  );
}

const SORT_LABEL: Record<ChatSort, string> = { updated: "Last updated", created: "Created" };

/** How the sidebar orders chats, and a way to fold every project at once. */
function ListOptions({
  sort,
  onSort,
  allFolded,
  onFoldAll,
}: {
  sort: ChatSort;
  onSort: (sort: ChatSort) => void;
  allFolded: boolean | undefined;
  onFoldAll: (fold: boolean) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Sort and fold chats"
          title="Sort and fold chats"
        >
          <SlidersHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ArrowDownUpIcon />
            Sort chats by
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={sort}
              onValueChange={(value) => onSort(value === "created" ? "created" : "updated")}
            >
              {(["updated", "created"] as const).map((value) => (
                <DropdownMenuRadioItem key={value} value={value}>
                  {SORT_LABEL[value]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {allFolded !== undefined && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onFoldAll(!allFolded)}>
              {allFolded ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
              {allFolded ? "Expand all projects" : "Collapse all projects"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChatList({
  catalog,
  projectId,
  folded,
  sort,
  onPrefs,
}: {
  catalog: CatalogResponse | undefined;
  projectId: string | undefined;
  folded: readonly string[];
  sort: ChatSort;
  onPrefs: (change: (prefs: SidebarPrefs) => SidebarPrefs) => void;
}) {
  const { user } = useSession();
  const query = useAllTasks();
  const openId = useMatch("/c/:id")?.params.id;
  const [params] = useSearchParams();
  const shownAgent = (openId && params.get(AGENT_PARAM)) || undefined;
  // Sub-agents arrive beside the chats that started them, and are listed under those.
  const { chats: tasks, agents } = useMemo(
    () => nestAgents(query.data?.pages.flatMap(pageRows) ?? []),
    [query.data],
  );
  // Every project is listed, with or without chats.
  const list = useProjectList(!!catalog);
  const { projects, other } = useMemo(
    () => sidebarChats(tasks, list.data, sort),
    [tasks, list.data, sort],
  );
  const navigate = useNavigate();
  const seen = useSeenResults(user.id);
  const states = useMemo(() => {
    const states = new Map<string, ChatState>();
    const listed = [...projects.flatMap((group) => group.tasks), ...other];
    for (const task of withAgents(listed, agents))
      states.set(task.id, chatState(task, seen, task.id === openId));
    return states;
  }, [projects, other, agents, seen, openId]);
  const lead = (tasks: readonly TaskDto[]) =>
    pressingState(statesOf(withAgents(tasks, agents), states));
  const { mutate: archiveChat } = useArchive(openId);
  const archive = (task: TaskDto) => archiveChat(task.id);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const fold = (key: string) =>
    onPrefs((prefs) => ({
      ...prefs,
      folded: prefs.folded.includes(key)
        ? prefs.folded.filter((entry) => entry !== key)
        : [...prefs.folded, key],
    }));
  const listing: Listing = {
    states,
    agents,
    folded,
    onFold: fold,
    openId,
    shownAgent,
    onArchive: archive,
  };
  const keys = projects.map((group) => group.key);
  const sectionOpen = !folded.includes(PROJECTS_SECTION);
  const otherOpen = !folded.includes(OTHER_SECTION);
  const options = (
    <div className={ON_HOVER}>
      <ListOptions
        sort={sort}
        onSort={(sort) => onPrefs((prefs) => ({ ...prefs, sort }))}
        allFolded={keys.length ? keys.every((key) => folded.includes(key)) : undefined}
        onFoldAll={(fold) =>
          onPrefs((prefs) => ({
            ...prefs,
            folded: fold
              ? [...new Set([...prefs.folded, ...keys])]
              : prefs.folded.filter((key) => !keys.includes(key)),
          }))
        }
      />
    </div>
  );

  return (
    // Pretend chats are there to be looked at: none of them has a page to open.
    <nav aria-label="Chats" className="@container flex min-h-0 flex-1 flex-col">
      {/* The edges fade where there are more chats above or below. Positioned, so the rows'
          hidden labels scroll with them instead of making the page itself taller. */}
      <div className="relative min-h-0 flex-1 scroll-fade-y overflow-y-auto overscroll-contain pb-3 pl-2 [scrollbar-gutter:stable]">
        {/* The scrollbar's room is always kept, so rows stay as wide when the list grows past
            the window. It counts towards the 8px at their end: 100cqw is the whole sidebar and
            100% leaves out the scrollbar and the 8px in front. */}
        <div className="pr-[max(0px,calc(100%-100cqw+1rem))]">
          {projects.length > 0 && (
            <section aria-labelledby="sidebar-projects" className="mb-4">
              <div className="group/row flex h-8 items-center text-muted-foreground hover:bg-foreground/[0.06]">
                <SectionToggle
                  id="sidebar-projects"
                  open={sectionOpen}
                  onFold={() => fold(PROJECTS_SECTION)}
                  state={lead(projects.flatMap((group) => group.tasks))}
                >
                  By project
                </SectionToggle>
                {options}
              </div>
              <Fold open={sectionOpen}>
                <ul className="grid min-w-0 grid-cols-1 gap-1">
                  {projects.map((group) => (
                    <ProjectFolder
                      key={group.key}
                      group={group}
                      current={projectId !== undefined && projectId === group.project?.id}
                      catalog={list.isSuccess ? catalog : undefined}
                      folded={folded.includes(group.key)}
                      onFold={() => fold(group.key)}
                      listing={listing}
                    />
                  ))}
                </ul>
              </Fold>
            </section>
          )}
          <section aria-labelledby="sidebar-other">
            <div className="group/row flex h-8 items-center text-muted-foreground hover:bg-foreground/[0.06]">
              <SectionToggle
                id="sidebar-other"
                open={otherOpen}
                onFold={() => fold(OTHER_SECTION)}
                state={lead(other)}
              >
                Other chats
              </SectionToggle>
              <div className={ON_HOVER}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="New chat without a project"
                  title="New chat without a project"
                  onClick={() => void navigate("/", { state: { newChatProject: null } })}
                >
                  <PlusIcon />
                </Button>
              </div>
              {!projects.length && options}
            </div>
            <Fold open={otherOpen}>
              {other.length > 0 ? (
                <ul aria-label="Other chats" className="grid min-w-0 grid-cols-1">
                  {other.map((task) => (
                    <ChatFamily key={task.id} task={task} listing={listing} />
                  ))}
                </ul>
              ) : (
                !query.isPending && !query.error && <p className={EMPTY}>No chats</p>
              )}
            </Fold>
          </section>
          {/* A folded group can hide an entire page. Keep pagination outside
            both sections, and avoid loading endless pages behind a fold. */}
          {query.hasNextPage &&
            (query.isFetchNextPageError || projects.length || !otherOpen ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full text-muted-foreground"
                disabled={query.isFetchingNextPage}
                onClick={loadMore}
              >
                {query.isFetchingNextPage
                  ? "Loading chats…"
                  : query.isFetchNextPageError
                    ? "Retry older chats"
                    : "Load older chats"}
              </Button>
            ) : (
              <LoadMore more loading={query.isFetchingNextPage} onLoad={loadMore} />
            ))}
        </div>
      </div>
    </nav>
  );
}

/** Which of the sidebar's own pages is open. */
function useWhere() {
  const { reviewsAvailable } = useSession();
  const reviews = !!useMatch("/reviews/*");
  const [params] = useSearchParams();
  const onBoard = !!useMatch("/") && !params.get("q")?.trim();
  return {
    home: onBoard && !params.has("projects"),
    projects: !!useMatch("/projects"),
    reviewsAvailable,
    reviews,
  };
}

/** The way to the Projects page, and straight to a new project. */
function ProjectsLink({
  catalog,
  current,
}: {
  catalog: CatalogResponse | undefined;
  current: boolean;
}) {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  return (
    <div className={CHAT_ROW}>
      <Link
        to="/projects"
        aria-current={current ? "page" : undefined}
        className={cn(ITEM, "flex-1 hover:bg-transparent aria-[current]:font-medium")}
      >
        <FoldersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">Projects</span>
      </Link>
      {catalog && (
        <div className={ON_HOVER}>
          <Button
            ref={addButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            className="cursor-pointer text-muted-foreground transition-none"
            aria-label="New project"
            title="New project"
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
          </Button>
        </div>
      )}
      {adding && catalog && (
        <ProjectDialog
          catalog={catalog}
          trigger={addButton}
          onClose={() => setAdding(false)}
          onSaved={({ id }) => void navigate("/", { state: { newChatProject: id } })}
        />
      )}
    </div>
  );
}

/** In place of the chats while settings are open: the way back, and each settings page. */
function SettingsList() {
  return (
    <div className="grid shrink-0 gap-2 px-2 pb-2">
      <Link to="/" className={cn(ITEM, "text-muted-foreground hover:text-foreground")}>
        <ArrowLeftIcon aria-hidden="true" className="size-4 shrink-0" />
        Back to chats
      </Link>
      <nav aria-labelledby="sidebar-settings" className="grid">
        <h2 id="sidebar-settings" className={cn("flex h-8 items-center px-2", HEADING)}>
          Settings
        </h2>
        {SETTINGS_SECTIONS.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end className={cn(ITEM, CURRENT)}>
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/**
 * The way around the app, down its left edge: a new chat, search, chats grouped by
 * project and their account. On the settings pages it lists those pages instead. Below
 * the width where it fits beside a chat it is a drawer that `open` slides over the page.
 */
export function Sidebar({
  open,
  onClose,
  collapsed,
  onCollapse,
  folded,
  sort,
  onPrefs,
  search,
  account,
  needsYou,
  hasUnread,
}: {
  open: boolean;
  onClose: () => void;
  collapsed: boolean;
  onCollapse: () => void;
  folded: readonly string[];
  sort: ChatSort;
  onPrefs: (change: (prefs: SidebarPrefs) => SidebarPrefs) => void;
  /** The command palette's button. */
  search: ReactNode;
  account: ReactNode;
  needsYou: number;
  hasUnread: boolean;
}) {
  const where = useWhere();
  const settings = !!useMatch("/settings/*");
  const selected = useComposerProjectId();
  const projectId = where.home ? selected : undefined;
  const query = useWorkspaceCatalog(true);
  const catalog = projectsAvailable(query.data) ? query.data : undefined;
  const homeLabel = [
    "New chat",
    hasUnread && "unread updates",
    needsYou > 0 && `${needsYou} need${needsYou === 1 ? "s" : ""} you`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      data-slot="sidebar"
      data-state={open ? "open" : "closed"}
      className={cn(
        "flex w-68 shrink-0 flex-col border-r pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
        SURFACE,
        // A drawer where there is no room beside the page.
        "max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-[min(19rem,calc(100vw-3rem))] max-lg:shadow-[8px_0_30px_-12px_rgb(0_0_0/0.35)] max-lg:transition-[translate,visibility] max-lg:duration-200 max-lg:ease-out max-lg:motion-reduce:transition-none",
        !open && "max-lg:invisible max-lg:-translate-x-full",
        // Beside the page it closes all the way, sliding its contents out of the left edge.
        "lg:overflow-hidden lg:transition-[width,visibility] lg:duration-300 lg:ease-panel lg:motion-reduce:transition-none",
        collapsed && "lg:invisible lg:w-0 lg:border-r-0",
      )}
    >
      <div className="flex min-h-0 w-full flex-1 flex-col lg:w-68 lg:shrink-0">
        <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-3">
          <Link to="/" aria-label="Boxes" className="flex min-w-0 items-center gap-2">
            <BrandMark />
            <span aria-hidden="true" className="truncate text-sm font-semibold tracking-tight">
              Boxes
            </span>
          </Link>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground max-lg:hidden"
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            onClick={onCollapse}
          >
            <PanelLeftCloseIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground lg:hidden"
            aria-label="Close sidebar"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
        {settings ? (
          <>
            <SettingsList />
            {/* Kept mounted for its shortcut, ⌘K, though its button is not shown here. */}
            <div hidden>{search}</div>
            <div className="flex-1" />
          </>
        ) : (
          <>
            <div className="grid shrink-0 gap-2 px-2 pb-2">
              <div className="flex min-w-0 items-center gap-1">{search}</div>
              <nav aria-label="Main" className="grid">
                <Link
                  to="/"
                  aria-label={homeLabel}
                  aria-current={where.home && !projectId ? "page" : undefined}
                  className={cn(ITEM, CURRENT)}
                >
                  <SquarePenIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">New chat</span>
                  {hasUnread && (
                    <span aria-hidden="true" className={cn("size-1.75 rounded-full", UNREAD_DOT)} />
                  )}
                </Link>
                {(catalog || query.isPending) && (
                  <ProjectsLink catalog={catalog} current={where.projects} />
                )}
                {where.reviewsAvailable && (
                  <Link
                    to="/reviews"
                    aria-current={where.reviews ? "page" : undefined}
                    className={cn(ITEM, CURRENT)}
                  >
                    <GitPullRequestIcon className="size-4 text-muted-foreground" />
                    Reviews
                  </Link>
                )}
              </nav>
            </div>
            <ChatList
              projectId={projectId}
              catalog={catalog}
              folded={folded}
              sort={sort}
              onPrefs={onPrefs}
            />
          </>
        )}
        <div className="shrink-0 border-t p-2">{account}</div>
      </div>
    </div>
  );
}

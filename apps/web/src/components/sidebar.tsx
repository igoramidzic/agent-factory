import type { CatalogResponse, TaskDto } from "@af/core/api-contract";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CloudIcon,
  ArrowDownUpIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleHelpIcon,
  Clock3Icon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  PanelLeftCloseIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useMatch, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useEnvironmentList } from "@/hooks/use-environments";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { BrandMark } from "@/components/layout/brand-mark";
import { useComposerEnvironmentId } from "@/components/composer-dock";
import { LoadMore } from "@/components/load-more";
import { NeedsYouCount } from "@/components/needs-you-count";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAllTasks } from "@/hooks/use-tasks";
import { readSeenResults } from "@/lib/seen-results";
import { environmentChoices } from "@/lib/environments";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { SETTINGS_SECTIONS } from "@/lib/settings";
import { isActive } from "@/lib/task-list";
import { applyTaskChange } from "@/lib/task-updates";
import {
  CHAT_STATE_LABEL,
  chatState,
  ENVIRONMENTS_SECTION,
  OTHER_SECTION,
  sidebarChats,
  type ChatGroup,
  type ChatSort,
  type ChatState,
  type SidebarPrefs,
} from "@/lib/sidebar";
import { cn, reducedMotion } from "@/lib/utils";

/** Number of chats shown per environment before expanding the group. */
const LISTED = 5;

const SURFACE = "bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]";

/** A row of the sidebar: a link or a button, full width, with its icon in front. */
const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
/** The page that is open: raised, with a bar on its leading edge. */
const CURRENT =
  "aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:shadow-[inset_2px_0_0_var(--foreground)]";
const CHAT_ROW =
  "group/row flex min-w-0 items-center hover:bg-foreground/[0.06] has-[[aria-current]]:bg-foreground/[0.08] has-[[aria-current]]:shadow-[inset_2px_0_0_var(--foreground)]";
/** A section's name, quieter than what it lists. */
const HEADING = "text-[0.75rem] font-medium text-muted-foreground";
/** Controls that show on a row only while it is pointed at or holds the focus. */
const ON_HOVER =
  "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100";

/** Starts a row's text under its environment's name, past the icon in front of it. */
const UNDER_NAME = "pl-7.5";

/** Said in place of a list that has nothing in it. */
const EMPTY = "flex h-8 items-center px-2 text-[0.8125rem] text-muted-foreground";

/** Only states worth a glance get a mark. The rest show nothing. */
const GLYPH: Partial<Record<ChatState, { icon: LucideIcon; className: string }>> = {
  "needs-you": { icon: CircleHelpIcon, className: "text-primary" },
  waiting: { icon: CircleHelpIcon, className: "text-muted-foreground" },
  working: { icon: LoaderCircleIcon, className: "text-info motion-safe:animate-spin" },
  queued: { icon: Clock3Icon, className: "text-muted-foreground" },
  failed: { icon: OctagonXIcon, className: "text-negative/80" },
};

function ChatMark({ state }: { state: ChatState }) {
  // News is a dot, the way unread things are marked everywhere else.
  if (state === "new-result" || state === "new-failure")
    return (
      <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center">
        <span
          className={cn(
            "size-2 rounded-full",
            state === "new-failure" ? "bg-negative" : "bg-positive",
          )}
        />
      </span>
    );
  const glyph = GLYPH[state];
  if (!glyph) return null;
  const { icon: Icon, className } = glyph;
  return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />;
}

/** How wide the archive button opens on a row, which the title makes room for. */
const ARCHIVE_WIDTH = 24;
/** Pixels a scrolling title moves each second. */
const SCROLL_SPEED = 32;

/** Where a title starts to fade before the end of the space it has, in pixels. Matches index.css. */
const CHAT_FADE = 24;

/**
 * A chat's title fades out at its end instead of being cut off. While its row is pointed at, a
 * title that does not fit scrolls to its end and back.
 */
function ChatTitle({
  title,
  hovered,
  archivable,
}: {
  title: string;
  hovered: boolean;
  archivable: boolean;
}) {
  const clip = useRef<HTMLSpanElement>(null);
  const [duration, setDuration] = useState<number>();
  useLayoutEffect(() => {
    const box = clip.current;
    if (!hovered || !box || reducedMotion()) return setDuration(undefined);
    // Measured before the archive button opens, so its width is counted in.
    const room = box.clientWidth - (archivable ? ARCHIVE_WIDTH : 0) - CHAT_FADE;
    const hidden = box.scrollWidth - room;
    // The moving takes 70% of each pass, the rest is a pause at either end.
    setDuration(box.scrollWidth > room ? Math.max(2.5, hidden / SCROLL_SPEED / 0.7) : undefined);
  }, [hovered, archivable, title]);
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

function ChatRow({
  task,
  state,
  open,
  nested = false,
  onArchive,
}: {
  task: TaskDto;
  state: ChatState;
  open: boolean;
  /** Listed under an environment. */
  nested?: boolean;
  onArchive?: (() => void) | undefined;
}) {
  const loud = state === "needs-you" || state === "new-result" || state === "new-failure";
  const [hovered, setHovered] = useState(false);
  return (
    <li
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className={CHAT_ROW}
    >
      <Link
        to={`/c/${task.id}`}
        title={task.title}
        aria-current={open ? "page" : undefined}
        className={cn(
          ITEM,
          "text-[0.8125rem] hover:bg-transparent aria-[current]:font-medium",
          loud ? "font-medium text-foreground" : "text-foreground/80",
          nested && UNDER_NAME,
        )}
      >
        <ChatTitle key={task.id} title={task.title} hovered={hovered} archivable={!!onArchive} />
        <span className="sr-only">, {CHAT_STATE_LABEL[state]}</span>
        <ChatMark state={state} />
      </Link>
      {onArchive && (
        <button
          type="button"
          aria-label={`Archive ${task.title}`}
          title="Archive"
          className={cn(
            "grid h-6 w-0 shrink-0 cursor-pointer place-items-center overflow-hidden text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
            "group-hover/row:mr-1 group-hover/row:w-6 group-hover/row:opacity-100 group-focus-within/row:mr-1 group-focus-within/row:w-6 group-focus-within/row:opacity-100 [@media(hover:none)]:mr-1 [@media(hover:none)]:w-6 [@media(hover:none)]:opacity-100",
          )}
          onClick={onArchive}
        >
          <ArchiveIcon aria-hidden="true" className="size-3.5" />
        </button>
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

/** Archives a chat from the sidebar, with a way back. Leaves its page if it is open. */
function useArchive(openId: string | undefined) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const archive = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      client.setArchived(id, archived),
    onSuccess: (task, { id, archived }) => {
      applyTaskChange(queryClient, { kind: "upsert", task });
      void queryClient.invalidateQueries({ queryKey: ["tasks", "all"] });
      if (!archived) return void toast.success("Chat restored");
      // Undo brings back the page it left.
      const left = id === openId;
      toast.success("Chat archived", {
        action: {
          label: "Undo",
          onClick: () =>
            archive.mutate(
              { id, archived: false },
              { onSuccess: () => left && void navigate(`/c/${id}`) },
            ),
        },
      });
      // In place of the chat, so Back can't return to it.
      if (left) void navigate("/", { replace: true });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (task: TaskDto) => archive.mutate({ id: task.id, archived: true });
}

function EnvironmentFolder({
  group,
  current,
  catalog,
  folded,
  onFold,
  states,
  openId,
  onArchive,
}: {
  group: ChatGroup;
  current: boolean;
  catalog: CatalogResponse | undefined;
  folded: boolean;
  onFold: () => void;
  states: ReadonlyMap<string, ChatState>;
  openId: string | undefined;
  onArchive: (task: TaskDto) => void;
}) {
  const [all, setAll] = useState(false);
  // One more than the limit is listed too, not hidden behind a button.
  const listed =
    all ||
    group.tasks.length <= LISTED + 1 ||
    group.tasks.slice(LISTED).some((task) => task.id === openId)
      ? group.tasks
      : group.tasks.slice(0, LISTED);
  // A folded environment still says that something in it wants the person.
  const waiting = group.tasks.filter((task) => states.get(task.id) === "needs-you").length;
  const { name, saved } = group;
  const navigate = useNavigate();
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
          <CloudIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {folded && <NeedsYouCount count={waiting} />}
        </button>
        {saved && catalog && environmentChoices(saved, catalog).every((repo) => repo.slug) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("mr-0.5 cursor-pointer text-muted-foreground transition-none", ON_HOVER)}
            aria-label={`New chat in ${name}`}
            title={`New chat in ${name}`}
            onClick={() => void navigate("/", { state: { newChatEnvironment: saved.id } })}
          >
            <SquarePenIcon aria-hidden="true" className="size-3.5" />
          </Button>
        )}
      </div>
      <Fold open={!folded}>
        {group.tasks.length ? (
          <ul aria-label={name}>
            {listed.map((task) => (
              <ChatRow
                key={task.id}
                task={task}
                state={states.get(task.id) ?? "done"}
                open={task.id === openId}
                nested
                onArchive={archiveFor(task, onArchive)}
              />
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

/** A row's archive action, where the chat can be archived now. */
const archiveFor = (task: TaskDto, onArchive: (task: TaskDto) => void) =>
  !isActive(task) ? () => onArchive(task) : undefined;

/** A section's heading, which folds it away. */
function SectionToggle({
  id,
  open,
  onFold,
  children,
}: {
  id: string;
  open: boolean;
  onFold: () => void;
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
          className={cn("size-3 motion-safe:transition-transform", !open && "-rotate-90")}
        />
      </button>
    </h2>
  );
}

const SORT_LABEL: Record<ChatSort, string> = { updated: "Last updated", created: "Created" };

/** How the sidebar orders chats, and a way to fold every environment at once. */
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
              {allFolded ? "Expand all environments" : "Collapse all environments"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ChatList({
  catalog,
  environmentId,
  folded,
  sort,
  onPrefs,
}: {
  catalog: CatalogResponse | undefined;
  environmentId: string | undefined;
  folded: readonly string[];
  sort: ChatSort;
  onPrefs: (change: (prefs: SidebarPrefs) => SidebarPrefs) => void;
}) {
  const { user } = useSession();
  const query = useAllTasks();
  const openId = useMatch("/c/:id")?.params.id;
  const tasks = useMemo(
    () => query.data?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])]) ?? [],
    [query.data],
  );
  // Every saved environment is listed, with or without chats. History can render entirely
  // from snapshots, even before the saved list loads.
  const saved = useEnvironmentList(!!catalog);
  const { environments, other } = useMemo(
    () => sidebarChats(tasks, saved.data, sort),
    [tasks, saved.data, sort],
  );
  // Read again when another chat is opened: the one left behind has been looked at.
  const seen = useMemo(() => readSeenResults(user.id), [user.id, openId]);
  const states = useMemo(() => {
    const states = new Map<string, ChatState>();
    for (const task of [...environments.flatMap((group) => group.tasks), ...other])
      states.set(task.id, chatState(task, seen, task.id === openId));
    return states;
  }, [environments, other, seen, openId]);
  const needsYou = other.filter((task) => states.get(task.id) === "needs-you").length;
  const archive = useArchive(openId);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const fold = (key: string) =>
    onPrefs((prefs) => ({
      ...prefs,
      folded: prefs.folded.includes(key)
        ? prefs.folded.filter((entry) => entry !== key)
        : [...prefs.folded, key],
    }));
  const keys = environments.map((group) => group.key);
  const sectionOpen = !folded.includes(ENVIRONMENTS_SECTION);
  const otherOpen = !folded.includes(OTHER_SECTION);
  const options = (
    <div className={cn("flex shrink-0 items-center pr-0.5", ON_HOVER)}>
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
    <nav aria-label="Chats" className="flex min-h-0 flex-1 flex-col">
      {/* The edges fade where there are more chats above or below. */}
      <div className="min-h-0 flex-1 scroll-fade-y overflow-y-auto overscroll-contain px-2 pb-3">
        {environments.length > 0 && (
          <section aria-labelledby="sidebar-environments" className="mb-4">
            <div className="group/row flex h-8 items-center text-muted-foreground hover:bg-foreground/[0.06]">
              <SectionToggle
                id="sidebar-environments"
                open={sectionOpen}
                onFold={() => fold(ENVIRONMENTS_SECTION)}
              >
                By environment
              </SectionToggle>
              {options}
            </div>
            <Fold open={sectionOpen}>
              <ul className="grid min-w-0 grid-cols-1 gap-1">
                {environments.map((group) => (
                  <EnvironmentFolder
                    key={group.key}
                    group={group}
                    current={environmentId !== undefined && environmentId === group.saved?.id}
                    catalog={saved.isSuccess ? catalog : undefined}
                    folded={folded.includes(group.key)}
                    onFold={() => fold(group.key)}
                    states={states}
                    openId={openId}
                    onArchive={archive}
                  />
                ))}
              </ul>
            </Fold>
          </section>
        )}
        <section aria-labelledby="sidebar-other">
          <div className="group/row flex h-8 items-center text-muted-foreground hover:bg-foreground/[0.06]">
            <SectionToggle id="sidebar-other" open={otherOpen} onFold={() => fold(OTHER_SECTION)}>
              Other chats
              <NeedsYouCount count={needsYou} />
            </SectionToggle>
            {!environments.length && options}
          </div>
          <Fold open={otherOpen}>
            {other.length > 0 ? (
              <ul aria-label="Other chats" className="grid min-w-0 grid-cols-1">
                {other.map((task) => (
                  <ChatRow
                    key={task.id}
                    task={task}
                    state={states.get(task.id) ?? "done"}
                    open={task.id === openId}
                    onArchive={archiveFor(task, archive)}
                  />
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
          (query.isFetchNextPageError || environments.length || !otherOpen ? (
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
    home: onBoard && !params.has("environments"),
    reviewsAvailable,
    reviews,
  };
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
 * environment and their account. On the settings pages it lists those pages instead. Below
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
  const selected = useComposerEnvironmentId();
  const environmentId = where.home ? selected : undefined;
  const catalog = useWorkspaceCatalog(true);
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
                  aria-current={where.home && !environmentId ? "page" : undefined}
                  className={cn(ITEM, CURRENT)}
                >
                  <SquarePenIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">New chat</span>
                  {hasUnread && (
                    <span aria-hidden="true" className="size-2 rounded-full bg-positive" />
                  )}
                </Link>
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
              environmentId={environmentId}
              catalog={
                catalog.data?.workspaceEnvironments && catalog.data.chatWorkspace
                  ? catalog.data
                  : undefined
              }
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

import type { ChatProject, TaskDto } from "@af/core/api-contract";
import {
  ArrowDownUpIcon,
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleHelpIcon,
  Clock3Icon,
  FolderIcon,
  FolderOpenIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  PanelLeftCloseIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link, useMatch, useSearchParams } from "react-router";
import { NewProject, ProjectActions } from "@/components/chat-projects";
import { useChatProjects } from "@/hooks/use-chat-projects";
import { BrandMark } from "@/components/layout/brand-mark";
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
import { useNow } from "@/hooks/use-now";
import { useAllTasks, useRecentTasks } from "@/hooks/use-tasks";
import { readSeenResults } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import {
  CHAT_STATE_LABEL,
  chatState,
  lastActivity,
  PROJECTS_SECTION,
  shortAge,
  sidebarChats,
  type ChatGroup,
  type ChatSort,
  type ChatState,
  type SidebarPrefs,
} from "@/lib/sidebar";
import { cn } from "@/lib/utils";

/** This many of a project's chats are listed until the rest are asked for. */
const LISTED = 5;

const SURFACE = "bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]";

/** A row of the sidebar: a link or a button, full width, with its icon in front. */
const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
/** The page that is open: raised, with a bar on its leading edge. */
const CURRENT =
  "aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:shadow-[inset_2px_0_0_var(--foreground)]";
/** A section's name, quieter than what it lists. */
const HEADING = "text-[0.75rem] font-medium text-muted-foreground";
/** Controls that show on a row only while it is pointed at or holds the focus. */
const ON_HOVER =
  "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100";

/** Only states worth a glance get a mark. The rest show how long ago the chat moved. */
const GLYPH: Partial<Record<ChatState, { icon: LucideIcon; className: string }>> = {
  "needs-you": { icon: CircleHelpIcon, className: "text-primary" },
  waiting: { icon: CircleHelpIcon, className: "text-muted-foreground" },
  working: { icon: LoaderCircleIcon, className: "text-info motion-safe:animate-spin" },
  queued: { icon: Clock3Icon, className: "text-muted-foreground" },
  failed: { icon: OctagonXIcon, className: "text-negative/80" },
};

function ChatMark({ state, age }: { state: ChatState; age: string }) {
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
  if (!glyph)
    return (
      <span
        aria-hidden="true"
        className="shrink-0 text-[0.6875rem] font-normal text-muted-foreground tabular-nums"
      >
        {age}
      </span>
    );
  const { icon: Icon, className } = glyph;
  return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />;
}

function ChatRow({
  task,
  state,
  open,
  now,
  inProject = false,
}: {
  task: TaskDto;
  state: ChatState;
  open: boolean;
  now: number;
  /** Lined up under its project's name. */
  inProject?: boolean;
}) {
  const loud = state === "needs-you" || state === "new-result" || state === "new-failure";
  return (
    <li className="min-w-0">
      <Link
        to={`/tasks/${task.id}`}
        title={task.title}
        aria-current={open ? "page" : undefined}
        className={cn(
          ITEM,
          CURRENT,
          "text-[0.8125rem]",
          inProject && "pl-7.5",
          loud ? "font-medium text-foreground" : "text-foreground/80",
        )}
      >
        <span className="min-w-0 flex-1">
          <TaskTitle key={task.id} title={task.title} className="block truncate" />
        </span>
        <span className="sr-only">, {CHAT_STATE_LABEL[state]}</span>
        <ChatMark state={state} age={shortAge(lastActivity(task), now)} />
      </Link>
    </li>
  );
}

function ProjectFolder({
  group,
  folded,
  onFold,
  states,
  openId,
  now,
}: {
  group: ChatGroup;
  folded: boolean;
  onFold: () => void;
  states: ReadonlyMap<string, ChatState>;
  openId: string | undefined;
  now: number;
}) {
  const [all, setAll] = useState(false);
  // One more than the limit is listed too, not hidden behind a button.
  const listed =
    all || group.tasks.length <= LISTED + 1 ? group.tasks : group.tasks.slice(0, LISTED);
  // A folded project still says that something in it wants the person.
  const waiting = group.tasks.filter((task) => states.get(task.id) === "needs-you").length;
  const { name } = group.project;
  const Icon = folded ? FolderIcon : FolderOpenIcon;
  return (
    <li className="min-w-0">
      <div className="group/row flex min-w-0 items-center hover:bg-foreground/[0.06]">
        <button
          type="button"
          aria-expanded={!folded}
          title={name}
          className={cn(ITEM, "text-[0.8125rem] hover:bg-transparent")}
          onClick={onFold}
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {folded && <NeedsYouCount count={waiting} />}
        </button>
        <div className={cn("flex shrink-0 items-center pr-0.5", ON_HOVER)}>
          <ProjectActions project={group.project} />
        </div>
      </div>
      {!folded && (
        <ul aria-label={name}>
          {!group.tasks.length && (
            <li className="py-1.5 pr-2 pl-7.5 text-[0.8125rem] text-muted-foreground/70">
              No chats
            </li>
          )}
          {listed.map((task) => (
            <ChatRow
              key={task.id}
              task={task}
              state={states.get(task.id) ?? "done"}
              open={task.id === openId}
              now={now}
              inProject
            />
          ))}
          {listed.length < group.tasks.length && (
            <li>
              <button
                type="button"
                className={cn(ITEM, "pl-7.5 text-[0.75rem] text-muted-foreground")}
                onClick={() => setAll(true)}
              >
                Show {group.tasks.length - listed.length} more
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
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
  allFolded: boolean;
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
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onFoldAll(!allFolded)}>
          {allFolded ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
          {allFolded ? "Expand all projects" : "Collapse all projects"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The person's projects, then every other chat, newest first. */
const NO_PROJECTS: ChatProject[] = [];
function ChatList({
  folded,
  sort,
  onPrefs,
  practice,
}: {
  folded: readonly string[];
  sort: ChatSort;
  onPrefs: (change: (prefs: SidebarPrefs) => SidebarPrefs) => void;
  practice: readonly TaskDto[] | undefined;
}) {
  const { user } = useSession();
  const now = useNow(30_000);
  const query = useAllTasks("mine");
  const { available, projects: projectQuery } = useChatProjects(!practice);
  const projectList = available && projectQuery.data ? projectQuery.data.projects : NO_PROJECTS;
  const openId = useMatch("/tasks/:id")?.params.id;
  const { projects, recents } = useMemo(
    () =>
      sidebarChats(
        practice ??
          query.data?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])]) ??
          [],
        projectList,
        sort,
      ),
    [practice, query.data, projectList, sort],
  );
  // Read again when another chat is opened: the one left behind has been looked at.
  const seen = useMemo(() => readSeenResults(user.id), [user.id, openId]);
  const states = useMemo(() => {
    const states = new Map<string, ChatState>();
    for (const task of [...projects.flatMap((group) => group.tasks), ...recents])
      states.set(task.id, chatState(task, seen, task.id === openId));
    return states;
  }, [projects, recents, seen, openId]);
  const needsYou = recents.filter((task) => states.get(task.id) === "needs-you").length;
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const fold = (key: string) =>
    onPrefs((prefs) => ({
      ...prefs,
      folded: prefs.folded.includes(key)
        ? prefs.folded.filter((entry) => entry !== key)
        : [...prefs.folded, key],
    }));
  const keys = projects.map((group) => group.key);
  const allFolded = keys.length > 0 && keys.every((key) => folded.includes(key));
  const sectionOpen = !folded.includes(PROJECTS_SECTION);

  return (
    // Pretend chats are there to be looked at: none of them has a page to open.
    <nav aria-label="Chats" inert={!!practice?.length} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {available && (
          <section aria-labelledby="sidebar-projects" className="mb-4">
            <div className="group/row flex h-8 items-center gap-1 text-muted-foreground">
              <h2 id="sidebar-projects" className="min-w-0 flex-1">
                <button
                  type="button"
                  aria-expanded={sectionOpen}
                  className={cn(
                    "flex h-8 cursor-pointer items-center gap-1 px-2 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
                    HEADING,
                  )}
                  onClick={() => fold(PROJECTS_SECTION)}
                >
                  Projects
                  <ChevronDownIcon
                    aria-hidden="true"
                    className={cn(
                      "size-3 motion-safe:transition-transform",
                      !sectionOpen && "-rotate-90",
                    )}
                  />
                </button>
              </h2>
              <div className={cn("flex shrink-0 items-center pr-0.5", ON_HOVER)}>
                <ListOptions
                  sort={sort}
                  onSort={(sort) => onPrefs((prefs) => ({ ...prefs, sort }))}
                  allFolded={allFolded}
                  onFoldAll={(fold) =>
                    onPrefs((prefs) => ({
                      ...prefs,
                      folded: fold
                        ? [...new Set([...prefs.folded, ...keys])]
                        : prefs.folded.filter((key) => !keys.includes(key)),
                    }))
                  }
                />
                <NewProject />
              </div>
            </div>
            {sectionOpen && (
              <>
                {projectQuery.isPending && (
                  <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
                    Loading projects…
                  </p>
                )}
                {projectQuery.error && (
                  <Button variant="ghost" size="sm" onClick={() => void projectQuery.refetch()}>
                    Retry projects
                  </Button>
                )}
                {projectQuery.isSuccess && !projects.length && (
                  <p className="px-2 py-1 text-[0.8125rem] text-muted-foreground/70">
                    No projects yet
                  </p>
                )}
                {projects.length > 0 && (
                  <ul className="grid min-w-0 grid-cols-1 gap-1">
                    {projects.map((group) => (
                      <ProjectFolder
                        key={group.key}
                        group={group}
                        folded={folded.includes(group.key)}
                        onFold={() => fold(group.key)}
                        states={states}
                        openId={openId}
                        now={now}
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        )}
        <section aria-labelledby="sidebar-recents">
          <h2 id="sidebar-recents" className={cn("flex h-8 items-center gap-2 px-2", HEADING)}>
            Recents
            <NeedsYouCount count={needsYou} />
          </h2>
          {recents.length > 0 ? (
            <ul aria-label="Recents" className="grid min-w-0 grid-cols-1">
              {recents.map((task) => (
                <ChatRow
                  key={task.id}
                  task={task}
                  state={states.get(task.id) ?? "done"}
                  open={task.id === openId}
                  now={now}
                />
              ))}
            </ul>
          ) : (
            !practice &&
            !query.isPending &&
            !query.error && (
              <p className="px-2 py-1 text-[0.8125rem] text-muted-foreground">
                {states.size
                  ? "All chats are in projects."
                  : "No chats yet. Your first one will show up here."}
              </p>
            )
          )}
          {!practice && !query.error && (
            <LoadMore
              more={query.hasNextPage}
              loading={query.isFetchingNextPage}
              onLoad={loadMore}
            />
          )}
        </section>
      </div>
    </nav>
  );
}

function TeamLink({ active }: { active: boolean }) {
  const tasks = useRecentTasks("others");
  if (!tasks?.length && !active) return null;
  const working = tasks?.filter((task) => task.status === "running").length ?? 0;
  const label = working ? `Team tasks, ${working} working` : "Team tasks";
  return (
    <Link
      to="/tasks?tasks=team"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={cn(ITEM, CURRENT)}
    >
      <UsersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">Team tasks</span>
      {working > 0 && (
        <span className="shrink-0 text-[0.75rem] text-muted-foreground">{working} working</span>
      )}
    </Link>
  );
}

/** Which of the sidebar's own pages is open. */
function useWhere() {
  const { seesAllTasks, reviewsAvailable } = useSession();
  const reviews = !!useMatch("/reviews/*");
  const [params] = useSearchParams();
  const onBoard = !!useMatch("/tasks") && !params.get("q")?.trim();
  const team = seesAllTasks && params.get("tasks") === "team";
  return { home: onBoard && !team, team: onBoard && team, seesAllTasks, reviewsAvailable, reviews };
}

/**
 * The way around the app, down its left edge: a new chat, search, the person's projects,
 * their recent chats and their account. Below the width where it fits beside a chat it is a drawer
 * that `open` slides over the page.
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
  touring,
  practice,
  needsYou,
  hasUnread,
  className,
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
  /** The tour shows pretend work: other people's are left out of it. */
  touring: boolean;
  /** What the tour lists in place of the person's own chats. */
  practice?: readonly TaskDto[] | undefined;
  needsYou: number;
  hasUnread: boolean;
  className?: string;
}) {
  const where = useWhere();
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
        className,
      )}
    >
      <div className="flex min-h-0 w-full flex-1 flex-col lg:w-68 lg:shrink-0">
        <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-3">
          <Link to="/tasks" aria-label="Boxes" className="flex min-w-0 items-center gap-2">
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
        <div className="grid shrink-0 gap-2 px-2 pb-2">
          <div className="flex min-w-0 items-center gap-1">{search}</div>
          <nav aria-label="Main" className="grid">
            <Link
              to="/tasks"
              data-tour="nav/tasks"
              aria-label={homeLabel}
              aria-current={where.home ? "page" : undefined}
              className={cn(ITEM, CURRENT)}
            >
              <SquarePenIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">New chat</span>
              {hasUnread && <span aria-hidden="true" className="size-2 rounded-full bg-positive" />}
            </Link>
            {where.reviewsAvailable && !touring && (
              <Link
                to="/reviews"
                aria-current={where.reviews ? "page" : undefined}
                className={cn(ITEM, CURRENT)}
              >
                <GitPullRequestIcon className="size-4 text-muted-foreground" />
                Reviews
              </Link>
            )}
            {where.seesAllTasks && !touring && <TeamLink active={where.team} />}
          </nav>
        </div>
        <ChatList folded={folded} sort={sort} onPrefs={onPrefs} practice={practice} />
        <div className="shrink-0 border-t p-2">{account}</div>
      </div>
    </div>
  );
}

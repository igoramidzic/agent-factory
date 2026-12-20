import type { ChatProject, TaskDto } from "@af/core/api-contract";
import {
  GitPullRequestIcon,
  BanIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  Clock3Icon,
  FolderGit2Icon,
  FolderIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link, useMatch, useSearchParams } from "react-router";
import { MoveChat, NewProject, ProjectActions } from "@/components/chat-projects";
import { useChatProjects } from "@/hooks/use-chat-projects";
import { BrandMark } from "@/components/layout/brand-mark";
import { LoadMore } from "@/components/load-more";
import { NeedsYouCount } from "@/components/needs-you-count";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import { useAllTasks, useRecentTasks } from "@/hooks/use-tasks";
import { useRepoLabel } from "@/lib/repo-label";
import { readSeenResults } from "@/lib/seen-results";
import { useSession } from "@/lib/session";
import {
  CHAT_STATE_LABEL,
  chatGroups,
  chatState,
  lastActivity,
  NO_REPOSITORY,
  shortAge,
  type ChatGroup,
  type ChatState,
} from "@/lib/sidebar";
import { cn } from "@/lib/utils";

/** This many of a repository's chats are listed until the rest are asked for. */
const LISTED = 6;

const SURFACE = "bg-[color-mix(in_oklab,var(--muted)_55%,var(--background))]";

/** A row of the sidebar: a link or a button, full width, with its icon in front. */
const ITEM =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-2 text-left text-xs outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset";
/** The page that is open: raised, with a bar on its leading edge. */
const CURRENT =
  "aria-[current]:bg-foreground/[0.08] aria-[current]:font-medium aria-[current]:shadow-[inset_2px_0_0_var(--foreground)]";

const GLYPH: Record<ChatState, { icon: LucideIcon; className: string } | null> = {
  "needs-you": { icon: CircleHelpIcon, className: "text-primary" },
  waiting: { icon: CircleHelpIcon, className: "text-muted-foreground" },
  working: { icon: LoaderCircleIcon, className: "text-info motion-safe:animate-spin" },
  queued: { icon: Clock3Icon, className: "text-muted-foreground" },
  // News is a dot, the way unread things are marked everywhere else.
  "new-result": null,
  "new-failure": null,
  failed: { icon: OctagonXIcon, className: "text-negative/80" },
  cancelled: { icon: BanIcon, className: "text-muted-foreground/70" },
  done: { icon: CircleCheckIcon, className: "text-muted-foreground/50" },
};

function ChatGlyph({ state }: { state: ChatState }) {
  const glyph = GLYPH[state];
  if (!glyph)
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
  const { icon: Icon, className } = glyph;
  return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />;
}

function ChatRow({
  task,
  projects,
  state,
  open,
  now,
}: {
  task: TaskDto;
  projects: ChatProject[];
  state: ChatState;
  open: boolean;
  now: number;
}) {
  const loud = state === "needs-you" || state === "new-result" || state === "new-failure";
  return (
    <li className="flex min-w-0 items-center">
      <Link
        to={`/tasks/${task.id}`}
        title={task.title}
        aria-current={open ? "page" : undefined}
        className={cn(
          ITEM,
          CURRENT,
          "text-[0.8125rem]",
          loud ? "font-medium text-foreground" : "text-foreground/80",
        )}
      >
        <ChatGlyph state={state} />
        <span className="min-w-0 flex-1">
          <TaskTitle key={task.id} title={task.title} className="block truncate" />
        </span>
        <span className="sr-only">, {CHAT_STATE_LABEL[state]}</span>
        <span
          aria-hidden="true"
          className="shrink-0 text-[0.6875rem] font-normal text-muted-foreground tabular-nums"
        >
          {shortAge(lastActivity(task), now)}
        </span>
      </Link>
      {projects.length > 0 && task.mine && task.workflow === "conversation" && !task.reviewOnly && (
        <MoveChat task={task} projects={projects} />
      )}
    </li>
  );
}

function GroupChats({
  projects,
  group,
  folded,
  onFold,
  states,
  openId,
  now,
}: {
  group: ChatGroup;
  projects: ChatProject[];
  folded: boolean;
  onFold: () => void;
  states: ReadonlyMap<string, ChatState>;
  openId: string | undefined;
  now: number;
}) {
  const label = useRepoLabel()(group.key);
  const [all, setAll] = useState(false);
  // One more than the limit is listed too, not hidden behind a button.
  const listed =
    all || group.tasks.length <= LISTED + 1 ? group.tasks : group.tasks.slice(0, LISTED);
  // A folded repository still says that something in it wants the person.
  const waiting = group.tasks.filter((task) => states.get(task.id) === "needs-you").length;
  const name = group.project?.name ?? (group.key === NO_REPOSITORY ? "No repository" : label);
  const Icon = group.project ? FolderIcon : FolderGit2Icon;
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-center text-muted-foreground">
        <button
          type="button"
          aria-expanded={!folded}
          title={group.project?.name ?? (group.key || undefined)}
          className={cn(ITEM, "h-7 gap-1.5 text-[0.75rem] font-medium text-muted-foreground")}
          onClick={onFold}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 motion-safe:transition-transform",
              !folded && "rotate-90",
            )}
          />
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {folded && <NeedsYouCount count={waiting} />}
        </button>
        {group.project && <ProjectActions project={group.project} />}
      </div>
      {!folded && (
        <ul aria-label={name} className={group.project ? "ml-3 border-l pl-1" : undefined}>
          {!group.tasks.length && group.project && (
            <li className="px-2 py-1 text-xs text-muted-foreground">No chats in this project</li>
          )}
          {listed.map((task) => (
            <ChatRow
              key={task.id}
              task={task}
              projects={projects}
              state={states.get(task.id) ?? "done"}
              open={task.id === openId}
              now={now}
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

/** The person's projects and remaining chats by repository. */
const NO_PROJECTS: ChatProject[] = [];
function ChatList({
  folded,
  onFold,
  practice,
}: {
  folded: readonly string[];
  onFold: (key: string) => void;
  practice: readonly TaskDto[] | undefined;
}) {
  const { user } = useSession();
  const now = useNow(30_000);
  const query = useAllTasks("mine");
  const { available, projects: projectQuery } = useChatProjects(!practice);
  const projects = available && projectQuery.data ? projectQuery.data.projects : NO_PROJECTS;
  const openId = useMatch("/tasks/:id")?.params.id;
  const groups = useMemo(
    () =>
      chatGroups(
        practice ??
          query.data?.pages.flatMap((page) => [...page.tasks, ...(page.olderActive ?? [])]) ??
          [],
        projects,
      ),
    [practice, query.data, projects],
  );
  // Read again when another chat is opened: the one left behind has been looked at.
  const seen = useMemo(() => readSeenResults(user.id), [user.id, openId]);
  const states = useMemo(() => {
    const states = new Map<string, ChatState>();
    for (const group of groups)
      for (const task of group.tasks)
        states.set(task.id, chatState(task, seen, task.id === openId));
    return states;
  }, [groups, seen, openId]);
  const needsYou = [...states.values()].filter((state) => state === "needs-you").length;
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const list = (groups: ChatGroup[]) => (
    <ul className="grid min-w-0 grid-cols-1 gap-2">
      {groups.map((group) => (
        <GroupChats
          key={group.key}
          group={group}
          projects={projects}
          folded={folded.includes(group.key)}
          onFold={() => onFold(group.key)}
          states={states}
          openId={openId}
          now={now}
        />
      ))}
    </ul>
  );
  const heading =
    "flex h-8 items-center gap-2 px-2 text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase";

  return (
    // Pretend chats are there to be looked at: none of them has a page to open.
    <nav aria-label="Chats" inert={!!practice?.length} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {available && (
          <section className="mb-2">
            <div className="flex items-center justify-between text-muted-foreground">
              <h2 className={heading}>Projects</h2>
              <NewProject />
            </div>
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
            {projects.length > 0 && list(groups.slice(0, projects.length))}
          </section>
        )}
        <h2 className={heading}>
          Chats
          <NeedsYouCount count={needsYou} />
        </h2>
        {groups.length > projects.length
          ? list(groups.slice(projects.length))
          : !practice &&
            !query.isPending &&
            !query.error && (
              <p className="px-2 py-1 text-[0.8125rem] text-muted-foreground">
                {groups.some((group) => group.tasks.length)
                  ? "All chats are in projects."
                  : "No chats yet. Your first one will show up here."}
              </p>
            )}
        {!practice && !query.error && (
          <LoadMore more={query.hasNextPage} loading={query.isFetchingNextPage} onLoad={loadMore} />
        )}
      </div>
    </nav>
  );
}

function TeamLink({ active, compact = false }: { active: boolean; compact?: boolean }) {
  const tasks = useRecentTasks("others");
  if (!tasks?.length && !active) return null;
  const working = tasks?.filter((task) => task.status === "running").length ?? 0;
  const label = working ? `Team tasks, ${working} working` : "Team tasks";
  if (compact)
    return (
      <Button asChild variant="ghost" size="icon" title={label}>
        <Link to="/tasks?tasks=team" aria-label={label} aria-current={active ? "page" : undefined}>
          <UsersIcon />
        </Link>
      </Button>
    );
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
 * The way around the app, down its left edge: a new chat, search, the person's chats by
 * repository and their account. Below the width where it fits beside a chat it is a drawer
 * that `open` slides over the page.
 */
export function Sidebar({
  open,
  onClose,
  collapsed,
  onCollapse,
  folded,
  onFold,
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
  onFold: (key: string) => void;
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
        collapsed && "lg:hidden",
        className,
      )}
    >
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
      <ChatList folded={folded} onFold={onFold} practice={practice} />
      <div className="shrink-0 border-t p-2">{account}</div>
    </div>
  );
}

/** The sidebar narrowed to a strip, where there is room for it beside the page. */
export function SidebarRail({
  onExpand,
  onSearch,
  account,
  touring,
  needsYou,
  className,
}: {
  onExpand: () => void;
  onSearch: () => void;
  account: ReactNode;
  touring: boolean;
  needsYou: number;
  className?: string;
}) {
  const where = useWhere();
  return (
    <div
      data-slot="sidebar-rail"
      className={cn(
        "hidden w-12 shrink-0 flex-col items-center gap-1 border-r py-2 lg:flex",
        SURFACE,
        className,
      )}
    >
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground"
        aria-label="Expand sidebar"
        title="Expand sidebar"
        onClick={onExpand}
      >
        <PanelLeftOpenIcon />
      </Button>
      <Button asChild variant="ghost" size="icon" title="New chat" className="relative">
        <Link to="/tasks" aria-label="New chat" aria-current={where.home ? "page" : undefined}>
          <SquarePenIcon />
          <NeedsYouCount count={needsYou} className="absolute -top-0.5 -right-0.5" />
        </Link>
      </Button>
      <Button variant="ghost" size="icon" aria-label="Search" title="Search" onClick={onSearch}>
        <SearchIcon />
      </Button>
      {where.reviewsAvailable && !touring && (
        <Button asChild variant="ghost" size="icon">
          <Link
            to="/reviews"
            aria-label="Reviews"
            title="Reviews"
            aria-current={where.reviews ? "page" : undefined}
          >
            <GitPullRequestIcon />
          </Link>
        </Button>
      )}
      {where.seesAllTasks && !touring && <TeamLink active={where.team} compact />}
      <div className="mt-auto">{account}</div>
    </div>
  );
}

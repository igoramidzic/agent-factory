import type { AgentContext, CatalogResponse, TaskDetailDto, TaskDto } from "@af/core/api-contract";
import {
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  HashIcon,
  LinkIcon,
  ListIcon,
  PanelRightIcon,
  SettingsIcon,
  SquareIcon,
  UserIcon,
} from "lucide-react";
import { useRef, useState, type ComponentType, type ReactNode, type Ref } from "react";
import { AgentShape } from "@/components/agent-shape";
import { ChatLink } from "@/components/agents";
import { ChatMark } from "@/components/chat-mark";
import { EnvironmentManager } from "@/components/environments";
import { GithubIcon } from "@/components/github-icon";
import { GitlabIcon } from "@/components/gitlab-icon";
import { STILL } from "@/components/task-split";
import { useEnvironmentList } from "@/hooks/use-environments";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { RepositoryLink } from "@/components/repository-link";
import { TaskOrigin } from "@/components/task-origin";
import { TaskTitle } from "@/components/task-title";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { copyText } from "@/lib/clipboard";
import { isGitLabRequest, taskRepoUrl, taskTarget } from "@/lib/format";
import { CHAT_STATE_LABEL, type ChatState } from "@/lib/sidebar";
import { nowDoing } from "@/lib/steps";
import { displayStatus, isActive } from "@/lib/task-list";
import { cn } from "@/lib/utils";

export function copyChatLink() {
  void copyText(window.location.origin + window.location.pathname, "Link");
}

/** A repository's host mark, from its catalog entry or else its address, or a plain repository. */
export function repositoryIcon(provider: string | undefined, url: string | null) {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(url ?? "")?.[1]?.toLowerCase() ?? "";
  if (provider === "github" || host === "github.com") return GithubIcon;
  if (provider === "gitlab" || /(^|\.)gitlab\./.test(host)) return GitlabIcon;
  return FolderGit2Icon;
}

function catalogRepo(
  catalog: CatalogResponse | undefined,
  tla: string | null,
  repo: string | null,
) {
  return catalog?.tlas.find((t) => t.key === tla)?.repos.find((r) => r.name === repo);
}

/** One line of the chat's details: an icon for what it is, then its value. */
function Fact({
  icon: Icon,
  label,
  children,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }>;
  label: string;
  children: ReactNode;
}) {
  return (
    <div title={label} className="flex min-h-8 min-w-0 items-center gap-2.5">
      <dt className="flex shrink-0 items-center">
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1">{children}</dd>
    </div>
  );
}

function CopyBranch({ value }: { value: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title="Copy branch"
      aria-label="Copy branch"
      onClick={() => void copyText(value, "Branch")}
    >
      <CopyIcon />
    </Button>
  );
}

/** The pull or merge request the chat published, or the link to open one from its branch. */
function RequestFact({ result }: { result: NonNullable<TaskDto["result"]> }) {
  if (result.kind !== "pull_request" && result.kind !== "branch") return null;
  if (!result.url) return null;
  const gitlab = isGitLabRequest(result.url);
  const request = gitlab ? "Merge request" : "Pull request";
  // A draft says so in its words: the details carry no badges.
  const label =
    result.kind === "pull_request"
      ? `${result.draft ? `Draft ${request.toLowerCase()}` : request} ${gitlab ? "!" : "#"}${result.number}`
      : `Open ${request.toLowerCase()}`;
  return (
    <Fact icon={GitPullRequestIcon} label={request}>
      <RepositoryLink fullPath label={label} url={result.url} />
    </Fact>
  );
}

const hasBranch = (task: TaskDto) =>
  task.result?.kind === "branch" || task.result?.kind === "pull_request";

/** Whether a chat has anything to list in its details, with `extra` listed after its facts. */
export function hasTaskDetails(task: TaskDto, extra?: ReactNode): boolean {
  return !!task.environment || !!taskTarget(task) || hasBranch(task) || !task.mine || !!extra;
}

function EnvironmentFacts({
  task,
  environment,
  repository,
}: {
  /** The working repository's line, given its host from the catalog. */
  repository: (provider: string | undefined) => ReactNode;
  task: TaskDto;
  environment: NonNullable<TaskDto["environment"]>;
}) {
  const catalog = useWorkspaceCatalog(true);
  const list = useEnvironmentList(task.mine && !!catalog.data?.workspaceEnvironments);
  const saved =
    task.mine &&
    catalog.data?.workspaceEnvironments &&
    list.data?.find((entry) => entry.id === environment.id);
  const trigger = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Fact icon={CloudIcon} label="Environment">
        <span className="min-w-0 flex-1 wrap-anywhere">{environment.name}</span>
        {saved && catalog.data && (
          <>
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-sm"
              title="Edit environment"
              aria-label="Edit environment"
              aria-haspopup="dialog"
              onClick={() => setEditing(true)}
            >
              <SettingsIcon />
            </Button>
            {editing && (
              <EnvironmentManager
                catalog={catalog.data}
                trigger={trigger}
                edit={saved}
                list={list}
                onClose={() => setEditing(false)}
              />
            )}
          </>
        )}
      </Fact>
      {repository(catalogRepo(catalog.data, task.tla, task.repo)?.scmProvider)}
      {environment.repositories.map(({ tla, repo }) => {
        if (tla === task.tla && repo === task.repo) return null;
        const entry = catalogRepo(catalog.data, tla, repo);
        const ref = { tla, repo, repoSlug: entry?.slug ?? null, repoUrl: entry?.repoUrl };
        const url = taskRepoUrl(ref);
        return (
          <Fact
            key={tla + "/" + repo}
            icon={repositoryIcon(entry?.scmProvider, url)}
            label="Repository"
          >
            <RepositoryLink fullPath label={taskTarget(ref) ?? repo} url={url} />
          </Fact>
        );
      })}
    </>
  );
}

/**
 * What there is to know about a chat beyond its name: where it works and for whom, then, under
 * a divider, what it has made so far, with `children` listed last among that work.
 */
export function TaskFacts({ task, children }: { task: TaskDto; children?: ReactNode }) {
  const target = taskTarget(task);
  const url = taskRepoUrl(task);
  // Outside an environment the address alone names the host: these facts also render signed out.
  const workingRepo = (provider?: string) =>
    target && (
      <Fact icon={repositoryIcon(provider, url)} label="Repository">
        <RepositoryLink fullPath={!!task.environment} label={target} url={url} />
      </Fact>
    );
  const place = !!task.environment || !!target || !task.mine;
  const branch =
    task.result?.kind === "branch" || task.result?.kind === "pull_request"
      ? task.result.branch
      : null;
  return (
    <>
      {place && (
        <dl className="grid grid-cols-1 text-muted-foreground">
          {task.environment ? (
            <EnvironmentFacts
              key={task.id}
              task={task}
              environment={task.environment}
              repository={workingRepo}
            />
          ) : (
            workingRepo()
          )}
          {!task.mine && (
            <Fact icon={UserIcon} label="Asked by">
              <span className="min-w-0 truncate">
                {task.requester?.displayName ?? "someone else"}
              </span>
            </Fact>
          )}
        </dl>
      )}
      {(branch !== null || !!children) && (
        <div
          data-slot="task-work"
          className={cn("flex flex-col", place && "mt-2 border-t border-input pt-2")}
        >
          {branch !== null && (
            <dl className="grid grid-cols-1 text-muted-foreground">
              <Fact icon={GitBranchIcon} label="Branch">
                <code className="min-w-0 wrap-anywhere select-all">{branch}</code>
                <CopyBranch value={branch} />
              </Fact>
              {task.result && <RequestFact result={task.result} />}
            </dl>
          )}
          {children && (
            <div className="flex min-h-8 flex-col items-start justify-center text-muted-foreground empty:hidden">
              {children}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Everything about a chat beyond its name, as listed beside it or behind "Chat details". */
export function TaskDetails({ task, children }: { task: TaskDto; children?: ReactNode }) {
  return (
    <>
      {task.environment && (
        <h2 className="mb-2 font-medium text-muted-foreground/70">Environment</h2>
      )}
      <TaskFacts task={task}>{children}</TaskFacts>
    </>
  );
}

/** Where a chat's details show: beside it while there is room, behind a button otherwise. */
export interface DetailsRail {
  docked: boolean;
  open: boolean;
  onToggle: () => void;
}

/** The panel beside the chat, and how to show it. Absent where a chat has none. */
export interface PanelToggle {
  open: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
  /** Shown as a dot while the panel is closed, for side chats with something new. */
  state?: ChatState | undefined;
}

/**
 * The bar over a chat, in one line: where it is and what it is called, what it is doing
 * while it works, and what can be done about it. Its menu archives or copies it. Everything else about it is
 * listed beside the conversation, or waits behind "Chat details" where there is no room.
 */
export function TaskSummary({
  task,
  step,
  context,
  loading,
  cancelling,
  onCancel,
  actions,
  menu,
  transcript,
  rail,
  panel,
  children,
}: {
  task: TaskDto & Pick<TaskDetailDto, "parent"> & { historyOnly?: boolean };
  step: string | undefined;
  context?: AgentContext;
  loading: boolean;
  cancelling: boolean;
  onCancel?: (() => void) | undefined;
  /** More buttons for the header, which stays in view. */
  actions?: ReactNode;
  /** More to do with the chat, ahead of the copies in its menu. */
  menu?: ReactNode;
  /** The conversation as Markdown, to copy. */
  transcript?: (() => string) | undefined;
  rail?: DetailsRail | undefined;
  panel?: PanelToggle | undefined;
  /** More about the task, listed with its details. */
  children?: ReactNode;
}) {
  const active = isActive(task);
  const status = displayStatus(task);
  const branch =
    task.result?.kind === "branch" || task.result?.kind === "pull_request"
      ? task.result.branch
      : undefined;
  const hasDetails = hasTaskDetails(task, children);
  const panelNews = panel?.open ? undefined : panel?.state;
  const detailsButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      title={
        rail?.docked ? (rail.open ? "Hide chat details" : "Show chat details") : "Chat details"
      }
      aria-label="Chat details"
      aria-pressed={rail?.docked ? rail.open : undefined}
      onClick={rail?.docked ? rail.onToggle : undefined}
      className={cn(
        "shrink-0 text-muted-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        rail?.docked && rail.open && "bg-muted text-foreground",
      )}
    >
      <ListIcon />
    </Button>
  );
  const doing =
    active && !task.historyOnly && !cancelling && !loading && task.status !== "awaiting_input"
      ? task.status === "running" && context?.compacting
        ? "compacting"
        : nowDoing(task, step)
      : undefined;
  return (
    <header className="@container/header z-10 min-w-0 shrink-0 border-b border-input bg-background text-xs">
      <div
        className={cn(
          "flex min-h-12 min-w-0 items-center gap-2 px-4 py-1.5 md:px-5",
          // Clear of the button that brings a closed sidebar back.
          "transition-[padding] duration-300 ease-panel motion-reduce:transition-none lg:group-data-[sidebar=collapsed]/workspace:pl-12",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          {task.agent && (
            // A sub-agent's chat says which chat started it, and leads back there.
            <>
              <ChatLink
                id={task.agent.parentId}
                title={task.parent?.title}
                className="max-w-[40%] min-w-0 shrink-[2] truncate text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              >
                {task.parent?.title ?? "Main chat"}
              </ChatLink>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            </>
          )}
          <h1
            title={task.title}
            className={cn(
              "min-w-0 font-medium tracking-tight",
              task.agent && "flex items-center gap-2",
            )}
          >
            {task.agent && <AgentShape chatId={task.agent.parentId} ordinal={task.agent.ordinal} />}
            <TaskTitle key={task.id} title={task.title} className="block truncate" />
          </h1>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Chat options"
                aria-label="Chat options"
                className="shrink-0 text-muted-foreground"
              >
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              {menu}
              {menu && <DropdownMenuSeparator />}
              {branch && (
                <DropdownMenuItem onSelect={() => void copyText(branch, "Branch")}>
                  <GitBranchIcon />
                  Copy branch
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void copyText(task.id, "Chat ID")}>
                <HashIcon />
                Copy chat ID
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={copyChatLink}>
                <LinkIcon />
                Copy chat link
              </DropdownMenuItem>
              {transcript && (
                <DropdownMenuItem onSelect={() => void copyText(transcript(), "Chat")}>
                  <FileTextIcon />
                  Copy as Markdown
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex shrink-0 items-center gap-1.5 text-xs @max-[38rem]/header:hidden">
            <TaskOrigin task={task} />
          </div>
        </div>
        {/* While it works, what it is doing right now. How it ended is in the conversation. */}
        <div data-slot="task-progress" className="flex max-w-[45%] min-w-0 items-center gap-2 pl-2">
          {cancelling ? (
            <span
              role="status"
              className="inline-flex h-6 shrink-0 items-center gap-1.5 bg-muted px-2 font-medium text-muted-foreground"
            >
              <SquareIcon aria-hidden="true" className="size-3.5" /> Cancelling…
            </span>
          ) : null}
          {doing === "compacting" ? (
            <span role="status" className="min-w-0 truncate text-muted-foreground max-lg:hidden">
              <span className="font-medium text-foreground">Automatically compacting.</span> This
              may take a couple of minutes.
            </span>
          ) : (
            doing &&
            task.workflow !== "conversation" && (
              <span
                title={doing}
                className="min-w-0 truncate text-muted-foreground @max-[33rem]/header:hidden"
              >
                {doing}
              </span>
            )
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden">
          {actions}
          {onCancel && task.mine && status === "awaiting_input" && !cancelling && (
            <Button variant="outline" size="sm" title="Cancel task" onClick={onCancel}>
              <SquareIcon data-icon="inline-start" />{" "}
              <span className="max-[350px]:sr-only">Cancel task</span>
            </Button>
          )}
        </div>
        {/* Room for the toggles, which are held to the corner. An open panel takes it over. */}
        <div
          aria-hidden="true"
          className={cn(
            "-ml-2 shrink-0 transition-[width] duration-300 ease-panel motion-reduce:transition-none",
            STILL,
            // Each toggle is 1.75rem with a 0.25rem gap, held 0.5rem from the edge: leave
            // room for every one shown, and a little more, so the actions never touch them.
            panel?.open
              ? "w-0"
              : panel && hasDetails
                ? "w-15"
                : panel || hasDetails
                  ? "w-8"
                  : "w-4",
          )}
        />
        {/* Held to the corner of the room the chat shares with its panel, not to this bar: they
            stay where they are while the panel opens over them, with its own controls in the
            same places. */}
        <div inert={panel?.open} className="absolute right-2 flex items-center gap-1">
          {!hasDetails ? null : rail?.docked || panel?.open ? (
            detailsButton
          ) : (
            <Popover>
              <PopoverTrigger asChild>{detailsButton}</PopoverTrigger>
              <PopoverContent
                align="end"
                aria-label="Chat details"
                className="max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto p-3"
              >
                <TaskDetails task={task}>{children}</TaskDetails>
              </PopoverContent>
            </Popover>
          )}
          {panel && (
            <Button
              ref={panel.ref}
              variant="ghost"
              size="icon-sm"
              title="Show panel"
              aria-label={
                panelNews ? `Show panel, side chat: ${CHAT_STATE_LABEL[panelNews]}` : "Show panel"
              }
              aria-expanded={panel.open}
              onClick={panel.onToggle}
              className="relative shrink-0 text-muted-foreground"
            >
              <PanelRightIcon />
              {panelNews && <ChatMark state={panelNews} className="absolute top-0 right-0" />}
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

import type {
  AgentContext,
  CatalogResponse,
  ChatRepository,
  TaskDetailDto,
  TaskDto,
} from "@af/core/api-contract";
import {
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  HashIcon,
  LinkIcon,
  ListIcon,
  PanelRightIcon,
  PencilIcon,
  SettingsIcon,
  SquareIcon,
} from "lucide-react";
import { Fragment, useRef, useState, type ComponentType, type ReactNode, type Ref } from "react";
import { AgentShape } from "@/components/agent-shape";
import { ChatLink } from "@/components/agents";
import { ChatMark } from "@/components/chat-mark";
import { useProjectEditor } from "@/components/chat-place";
import { STILL } from "@/components/task-split";
import type { Rename } from "@/hooks/use-rename";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { repositoryIcon, RepositoryLink } from "@/components/repository-link";
import { RenameInput } from "@/components/rename-input";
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
import { cn } from "@/lib/utils";

export function copyChatLink() {
  void copyText(window.location.origin + window.location.pathname, "Link");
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
  return !!task.projectId || !!taskTarget(task) || hasBranch(task) || !!extra;
}

/** The chat's project, then the repositories it was started with. */
function ProjectFacts({
  task,
  repository,
}: {
  task: TaskDto;
  /** The line of the repository it is recorded in, given its host from the catalog. */
  repository: (provider: string | undefined) => ReactNode;
}) {
  const catalog = useWorkspaceCatalog(true);
  const { name, loading, trigger, edit, dialog } = useProjectEditor(task);
  // In the project's order, wherever the chat is recorded.
  const repositories = task.environment?.repositories ?? [];
  const isWorking = ({ tla, repo }: ChatRepository) => tla === task.tla && repo === task.repo;
  const working = repository(catalogRepo(catalog.data, task.tla, task.repo)?.scmProvider);
  return (
    <>
      {(name !== undefined || loading) && (
        <Fact icon={FolderIcon} label="Project">
          {name === undefined ? (
            <span className="h-2.5 w-24 bg-foreground/10 motion-safe:animate-pulse" />
          ) : (
            <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
          )}
          {edit && (
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-sm"
              title="Edit project"
              aria-label="Edit project"
              aria-haspopup="dialog"
              onClick={edit}
            >
              <SettingsIcon />
            </Button>
          )}
          {dialog}
        </Fact>
      )}
      {!repositories.some(isWorking) && working}
      {repositories.map(({ tla, repo }) => {
        if (isWorking({ tla, repo })) return <Fragment key={tla + "/" + repo}>{working}</Fragment>;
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
 * What there is to know about a chat beyond its name: where it works, then, under a divider,
 * what it has made so far, with `children` listed last among that work.
 */
export function TaskFacts({ task, children }: { task: TaskDto; children?: ReactNode }) {
  const target = taskTarget(task);
  const url = taskRepoUrl(task);
  const launched = !!task.projectId || !!task.environment;
  // Outside a project the address alone names the host: these facts also render signed out.
  const workingRepo = (provider?: string) =>
    target && (
      <Fact icon={repositoryIcon(provider, url)} label="Repository">
        <RepositoryLink fullPath={launched} label={target} url={url} />
      </Fact>
    );
  const place = launched || !!target;
  const branch =
    task.result?.kind === "branch" || task.result?.kind === "pull_request"
      ? task.result.branch
      : null;
  return (
    <>
      {place && (
        <dl className="grid grid-cols-1 text-muted-foreground">
          {launched ? (
            <ProjectFacts key={task.id} task={task} repository={workingRepo} />
          ) : (
            workingRepo()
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
      {task.projectId && <h2 className="mb-2 font-medium text-muted-foreground/70">Project</h2>}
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
 * The bar over a chat, in one line: where it is and what it is called, and what can be done
 * about it. Its menu archives or copies it. Everything else about it is listed beside the
 * conversation, or waits behind "Chat details" where there is no room.
 */
export function TaskSummary({
  task,
  context,
  loading,
  cancelling,
  actions,
  rename,
  menu,
  transcript,
  rail,
  panel,
  className,
  children,
}: {
  className?: string;
  task: TaskDto & Pick<TaskDetailDto, "parent">;
  context?: AgentContext;
  loading: boolean;
  cancelling: boolean;
  /** More buttons for the header, which stays in view. */
  actions?: ReactNode;
  /** Lets the title be edited in place. */
  rename?: Rename | undefined;
  /** More to do with the chat, ahead of the copies in its menu. */
  menu?: ReactNode;
  /** The conversation as Markdown, to copy. */
  transcript?: (() => string) | undefined;
  rail?: DetailsRail | undefined;
  panel?: PanelToggle | undefined;
  /** More about the task, listed with its details. */
  children?: ReactNode;
}) {
  const branch =
    task.result?.kind === "branch" || task.result?.kind === "pull_request"
      ? task.result.branch
      : undefined;
  const title = rename?.title ?? task.title;
  const [renaming, setRenaming] = useState(false);
  // Waits for the menu to close, which would take the focus back from the title.
  const renameNext = useRef(false);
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
  return (
    <header
      className={cn(
        "@container/header z-10 min-w-0 shrink-0 border-b border-input bg-background text-xs",
        className,
      )}
    >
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
            title={title}
            className={cn(
              "min-w-0 font-medium tracking-tight",
              task.agent && "flex items-center gap-2",
            )}
          >
            {task.agent && <AgentShape chatId={task.agent.parentId} ordinal={task.agent.ordinal} />}
            {rename && renaming ? (
              <RenameInput
                key={task.id}
                title={title}
                // As wide as what is typed. The padding is taken back, so the text stays put.
                className="-mx-1.5 -my-0.5 block field-sizing-content max-w-[calc(100%+0.75rem)] bg-muted px-1.5 py-0.5"
                onDone={(next) => {
                  setRenaming(false);
                  if (next) rename.save(next);
                }}
              />
            ) : (
              <span className="block min-w-0" onDoubleClick={rename && (() => setRenaming(true))}>
                <TaskTitle key={task.id} title={title} className="block truncate" />
              </span>
            )}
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
            <DropdownMenuContent
              align="start"
              className="w-56"
              onCloseAutoFocus={(event) => {
                if (!renameNext.current) return;
                renameNext.current = false;
                event.preventDefault();
                setRenaming(true);
              }}
            >
              {rename && (
                <DropdownMenuItem onSelect={() => (renameNext.current = true)}>
                  <PencilIcon />
                  Rename
                </DropdownMenuItem>
              )}
              {menu}
              {(rename || menu) && <DropdownMenuSeparator />}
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
                Copy private link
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
        {/* Only what holds it up. What it is doing and how it ended are in the conversation. */}
        <div data-slot="task-progress" className="flex max-w-[45%] min-w-0 items-center gap-2 pl-2">
          {cancelling ? (
            <span
              role="status"
              className="inline-flex h-6 shrink-0 items-center gap-1.5 bg-muted px-2 font-medium text-muted-foreground"
            >
              <SquareIcon aria-hidden="true" className="size-3.5" /> Cancelling…
            </span>
          ) : (
            !loading &&
            task.status === "running" &&
            context?.compacting && (
              <span role="status" className="min-w-0 truncate text-muted-foreground max-lg:hidden">
                <span className="font-medium text-foreground">Automatically compacting.</span> This
                may take a couple of minutes.
              </span>
            )
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden">{actions}</div>
        {/* Room for the toggles, which are held to the corner. An open panel takes it over. */}
        <div
          aria-hidden="true"
          className={cn(
            "-ml-2 shrink-0 transition-[width] duration-300 ease-panel motion-reduce:transition-none",
            STILL,
            // Each toggle is 1.75rem with a 0.25rem gap, held 0.5rem from the edge. With this
            // bar's own padding, that leaves the same gap between them and the actions.
            panel?.open
              ? "w-0"
              : panel && hasDetails
                ? "w-14 md:w-13"
                : panel || hasDetails
                  ? "w-6 md:w-5"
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

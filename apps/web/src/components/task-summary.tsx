import type { AgentContext, TaskDto } from "@af/core/api-contract";
import {
  ArrowUpRightIcon,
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
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { toast } from "sonner";
import { EnvironmentManager } from "@/components/environments";
import { useEnvironmentList } from "@/hooks/use-environments";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { environmentChoices, profileLabel } from "@/lib/environments";
import { ContextMeter } from "@/components/context-meter";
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
import { CommandProgress } from "./command-progress";
import type { StageTiming, CommandItem } from "@/lib/activity";
import { GitlabIcon } from "@/components/gitlab-icon";
import { isGitLabRequest, formatElapsed, taskRepoUrl, taskTarget } from "@/lib/format";
import { nowDoing } from "@/lib/steps";
import { displayStatus, isActive } from "@/lib/task-list";
import { cn } from "@/lib/utils";

async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(what + " copied");
  } catch {
    toast.error("Could not copy " + what.toLowerCase());
  }
}

export function copyChatLink() {
  void copyText(window.location.origin + window.location.pathname, "Link");
}

/** One line of the chat's details: an icon for what it is, then its value. */
function Fact({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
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

function ResultAction({ result }: { result: NonNullable<TaskDto["result"]> }) {
  if (result.kind === "no_changes" || result.kind === "patch") {
    return (
      <span className="text-muted-foreground">
        {result.kind === "patch" ? "Patch only" : "No changes"}
      </span>
    );
  }
  if (!result.url) return null;
  const gitlab = isGitLabRequest(result.url);
  const RequestIcon = gitlab ? GitlabIcon : GitPullRequestIcon;
  const request = gitlab ? "merge request" : "pull request";
  const number = result.kind === "pull_request" ? ` ${gitlab ? "!" : "#"}${result.number}` : "";
  const action = result.kind === "branch" ? "Open" : result.draft ? "View draft" : "View";
  const label = `${action} ${request}${number}`;
  return (
    <Button asChild size="sm">
      <a href={result.url} target="_blank" rel="noreferrer" aria-label={label}>
        <RequestIcon data-icon="inline-start" />
        <span className="hidden sm:inline">{label}</span>
        <span className="sm:hidden">
          {gitlab ? "MR" : "PR"}
          {number}
        </span>
        <ArrowUpRightIcon className="max-sm:hidden" data-icon="inline-end" />
      </a>
    </Button>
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
  children,
}: {
  children: ReactNode;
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
  const choices = catalog.data && environmentChoices(environment, catalog.data);
  return (
    <>
      <Fact icon={CloudIcon} label="Environment">
        <span className="min-w-0 flex-1 wrap-anywhere text-foreground">{environment.name}</span>
        <span className="shrink-0 bg-muted px-1.5 py-0.5 text-[0.6875rem]">
          {profileLabel[environment.profile]} · v{environment.version}
        </span>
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
      {children}
      {environment.repositories.map(({ tla, repo }, index) => {
        if (tla === task.tla && repo === task.repo) return null;
        const ref = { tla, repo, repoSlug: choices?.[index]?.slug ?? null };
        return (
          <Fact key={tla + "/" + repo} icon={FolderGit2Icon} label="Repository">
            <RepositoryLink fullPath label={taskTarget(ref) ?? repo} url={taskRepoUrl(ref)} />
          </Fact>
        );
      })}
    </>
  );
}

/** What there is to know about a chat beyond its name: where it works, on what, and for whom. */
export function TaskFacts({ task }: { task: TaskDto }) {
  const target = taskTarget(task);
  const workingRepo = target && (
    <Fact icon={FolderGit2Icon} label="Repository">
      <RepositoryLink fullPath={!!task.environment} label={target} url={taskRepoUrl(task)} />
    </Fact>
  );
  return (
    <dl className="grid grid-cols-1 text-muted-foreground">
      {task.environment ? (
        <EnvironmentFacts key={task.id} task={task} environment={task.environment}>
          {workingRepo}
        </EnvironmentFacts>
      ) : (
        workingRepo
      )}
      {(task.result?.kind === "branch" || task.result?.kind === "pull_request") && (
        <Fact icon={GitBranchIcon} label="Branch">
          <code className="min-w-0 wrap-anywhere select-all">{task.result.branch}</code>
          <CopyBranch value={task.result.branch} />
        </Fact>
      )}
      {!task.mine && (
        <Fact icon={UserIcon} label="Asked by">
          <span className="min-w-0 truncate">{task.requester?.displayName ?? "someone else"}</span>
        </Fact>
      )}
    </dl>
  );
}

/** Everything about a chat beyond its name, as listed beside it or behind "Chat details". */
export function TaskDetails({ task, children }: { task: TaskDto; children?: ReactNode }) {
  return (
    <>
      {task.environment && <h2 className="mb-2 font-medium text-foreground">Environment</h2>}
      <TaskFacts task={task} />
      <div className="flex min-h-8 flex-col items-start justify-center text-muted-foreground empty:hidden">
        {children}
      </div>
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
}

/**
 * The bar over a chat, in one line: where it is and what it is called, what it is doing
 * while it works, and what can be done about it. Its menu archives or copies it. Everything else about it is
 * listed beside the conversation, or waits behind "Chat details" where there is no room.
 */
export function TaskSummary({
  task,
  step,
  command,
  context,
  timing,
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
  task: TaskDto;
  timing: StageTiming;
  step: string | undefined;
  command?: CommandItem;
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
  const elapsed = Object.values(timing.durations).reduce((sum, ms) => sum + ms, 0);
  const active = isActive(task);
  const status = displayStatus(task);
  const meter = task.status === "running" && !loading && !cancelling ? context : undefined;
  const target = taskTarget(task);
  const branch =
    task.result?.kind === "branch" || task.result?.kind === "pull_request"
      ? task.result.branch
      : undefined;
  const hasDetails = hasTaskDetails(task, children);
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
    active && !cancelling && !loading && task.status !== "awaiting_input"
      ? meter?.compacting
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
        {/* Where the chat is, then its name, as a path. */}
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          {target && (
            <div className="flex max-w-40 min-w-0 shrink-0 items-center gap-2 text-muted-foreground @max-[44rem]/header:hidden @min-[60rem]/header:max-w-64">
              <FolderGit2Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="sr-only">Repository:</span>
              <RepositoryLink compact label={target} url={taskRepoUrl(task)} />
              <span aria-hidden="true" className="text-muted-foreground/60">
                /
              </span>
            </div>
          )}
          <h1 title={task.title} className="min-w-0 font-medium tracking-tight">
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
          {command ? null : doing === "compacting" ? (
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
          {doing && !command && (
            <span className="shrink-0 font-mono text-[0.75rem] text-muted-foreground tabular-nums">
              {formatElapsed(elapsed)}
            </span>
          )}
          {meter && <ContextMeter context={meter} />}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden">
          {task.unansweredQuestions && (
            <span className="text-muted-foreground max-sm:hidden">No changes</span>
          )}
          {actions}
          {onCancel && task.mine && status === "awaiting_input" && !cancelling && (
            <Button variant="outline" size="sm" title="Cancel task" onClick={onCancel}>
              <SquareIcon data-icon="inline-start" />{" "}
              <span className="max-[350px]:sr-only">Cancel task</span>
            </Button>
          )}
          {task.result && !task.unansweredQuestions && <ResultAction result={task.result} />}
        </div>
        {/* Room for the toggles, which are held to the corner. An open panel takes it over. */}
        <div
          aria-hidden="true"
          className={cn(
            "-ml-2 shrink-0 transition-[width] duration-300 ease-panel motion-reduce:transition-none",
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
              aria-label="Show panel"
              aria-expanded={panel.open}
              onClick={panel.onToggle}
              className="shrink-0 text-muted-foreground"
            >
              <PanelRightIcon />
            </Button>
          )}
        </div>
      </div>
      {doing && command && (
        <div className="flex flex-wrap items-baseline gap-x-2 px-4 pb-2 text-muted-foreground md:px-5">
          <CommandProgress item={command} />
        </div>
      )}
    </header>
  );
}

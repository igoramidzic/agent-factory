import type { SuggestionDto } from "@af/core/api-contract";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  CornerDownRightIcon,
  GitMergeConflictIcon,
  LoaderIcon,
  MessageSquareTextIcon,
  Settings2Icon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { Link, useNavigate } from "react-router";
import { GitlabIcon } from "@/components/gitlab-icon";
import { MarkdownPreview } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import { useRepoLabel } from "@/lib/repo-label";
import {
  groupSuggestions,
  kindOf,
  useSuggestionAutomation,
  useDismissSuggestion,
  useStartSuggestion,
  useSuggestions,
  type SuggestionGroup,
} from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const TYPES = {
  comment: {
    label: "Comment",
    icon: MessageSquareTextIcon,
    badge: "bg-blue-100 text-blue-800 ring-blue-500/20 dark:bg-blue-400/15 dark:text-blue-200",
    open: "Read the comments",
    action: "address feedback",
    task: "A task checks each comment against the code, makes and tests the changes, and replies in every thread.",
  },
  conflict: {
    label: "Merge conflict",
    icon: GitMergeConflictIcon,
    badge: "bg-amber-100 text-amber-900 ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-200",
    open: "See the merge conflict",
    action: "resolve merge conflicts",
    task: "A task resolves the conflicts with the target branch, keeping both changes, and updates this branch.",
  },
  security: {
    label: "Security",
    icon: ShieldAlertIcon,
    badge: "bg-rose-100 text-rose-800 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-200",
    open: "See the security finding",
    action: "address security findings",
    task: "A task confirms the finding against the code and applies the smallest safe fix. Checks stay on.",
  },
};

export function SuggestionBadge({ kind }: { kind: keyof typeof TYPES }) {
  const { label, icon: Icon, badge } = TYPES[kind];
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center gap-1 px-1.5 font-medium ring-1 ring-inset ${badge}`}
    >
      <Icon aria-hidden="true" className="size-3" /> {label}
    </span>
  );
}

export const threadCount = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

/** Where a merge request lives, as a link to it on GitLab when there is one. */
export function MergeRequestLink({ group }: { group: SuggestionGroup }) {
  const label = useRepoLabel();
  const { project, number, url } = group;
  const name = (
    <>
      <GitlabIcon className="mr-1 size-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
      <span className="truncate">{label(project)}</span>!{number}
    </>
  );
  const className = "inline-flex min-w-0 items-center text-xs text-muted-foreground";
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={`${project}!${number}`}
      aria-label={`Open ${project}!${number} on GitLab`}
      className={cn(className, "hover:text-foreground hover:underline")}
    >
      {name}
      <ArrowUpRightIcon aria-hidden="true" className="ml-0.5 size-3 shrink-0" />
    </a>
  ) : (
    <span className={className} title={`${project}!${number}`}>
      {name}
    </span>
  );
}

/** Starting and dismissing, shared by every row so that one start holds the others back. */
export function useSuggestionActions() {
  const start = useStartSuggestion();
  const dismiss = useDismissSuggestion();
  const navigate = useNavigate();
  return { start, dismiss, navigate };
}

/** Start work on one thing a merge request needs, or put it away. */
export function IssueActions({
  suggestion,
  index,
  compact = false,
  actions: { start, dismiss, navigate },
}: {
  suggestion: SuggestionDto;
  index: number;
  /** On a narrow screen, leave the room to what the suggestion says. */
  compact?: boolean;
  actions: ReturnType<typeof useSuggestionActions>;
}) {
  const { repoId, project, number, followUpId } = suggestion;
  const kind = kindOf(suggestion);
  const type = TYPES[kind];
  const starting =
    start.isPending && start.variables.repoId === repoId && start.variables.number === number;
  const pending = starting && (start.variables.kind ?? "comment") === kind;
  const action = followUpId ? "Follow up" : "Start task";
  const Icon = followUpId ? CornerDownRightIcon : ArrowUpIcon;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        variant="secondary"
        size="sm"
        className="border-violet-400/30 bg-violet-500/15 text-violet-800 hover:bg-violet-500/25 dark:text-violet-200"
        aria-label={`${action} to ${type.action} on ${project}!${number}`}
        aria-busy={pending}
        disabled={start.isPending}
        onClick={() =>
          start.mutate(suggestion, { onSuccess: (task) => void navigate(`/tasks/${task.id}`) })
        }
      >
        {pending ? <LoaderIcon className="animate-spin" /> : <Icon />}
        <span className={cn(compact && "max-sm:sr-only")}>{pending ? "Starting…" : action}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={`Dismiss ${kind === "comment" ? "" : type.label.toLowerCase() + " "}suggestion for ${project}!${number}`}
        title="Dismiss suggestion"
        disabled={starting}
        onClick={() => dismiss(suggestion, index)}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** One line on what a merge request needs: enough to tell whether to open it. */
function IssuePreview({ suggestion }: { suggestion: SuggestionDto }) {
  if (!("excerpt" in suggestion)) return <span className="truncate">{suggestion.summary}</span>;
  return (
    <span className="line-clamp-3 wrap-anywhere sm:line-clamp-2">
      {suggestion.count > 1 && (
        <span className="text-muted-foreground">{threadCount(suggestion.count)}, latest from </span>
      )}
      <span className="font-medium">@{suggestion.author}</span>{" "}
      <MarkdownPreview text={suggestion.excerpt} className="text-foreground/80" />
    </span>
  );
}

/** The suggestion the tour explains, whatever GitLab has for this person. */
const EXAMPLE: SuggestionDto[] = [
  {
    project: "practice/storefront",
    repoId: "practice",
    followUpId: null,
    url: "",
    number: 42,
    title: "Improve keyboard navigation",
    noteId: 1,
    author: "sam",
    count: 1,
    excerpt: "Can Escape close the filter menu too?",
  },
];

/**
 * What the person's open merge requests need, one entry for each merge request.
 * `example`: show the tour's own suggestion. The tour keeps the page from being clicked.
 * `onOpen`: opens a merge request beside the page, where its comments can be read in full.
 */
export function TaskSuggestions({
  example = false,
  selected,
  onOpen,
}: {
  example?: boolean;
  selected?: string | undefined;
  onOpen?: (key: string, index: number) => void;
}) {
  const query = useSuggestions();
  const actions = useSuggestionActions();
  const { start } = actions;
  const automation = useSuggestionAutomation();
  const { suggestionsAvailable } = useSession();
  const found = gitlabUnavailable(query.error) ? [] : (query.data?.suggestions ?? []);
  const groups = groupSuggestions(example ? EXAMPLE : found);
  const loadError = !example && query.error && !gitlabUnavailable(query.error);
  // The tour shows its own suggestion and keeps real settings out of reach.
  const settings =
    !example &&
    (automation.query.data !== undefined ||
      (automation.query.error && !gitlabUnavailable(automation.query.error)));
  // Always on the page, even empty or with no GitLab to check.
  const noGitLab = suggestionsAvailable === false || gitlabUnavailable(query.error);

  return (
    <section
      className="grid min-w-0 animate-reveal gap-2.5 motion-reduce:animate-none"
      aria-labelledby="suggestions"
      data-tour={example ? "suggestion" : undefined}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 id="suggestions" className="text-sm font-medium">
            Suggestions
          </h2>
          {groups.length > 0 && (
            <span className="truncate text-xs text-muted-foreground">
              {groups.length === 1 ? "1 merge request" : `${groups.length} merge requests`}
            </span>
          )}
        </div>
        {settings && <AutomaticTasks {...automation} />}
      </div>
      {!groups.length && !loadError && (
        <div className="grid min-h-20 place-items-center border border-dashed border-foreground/20 px-4 py-6 text-center text-xs text-muted-foreground">
          {/* Blank until GitLab answers, so nothing flashes. */}
          {noGitLab
            ? "Suggestions from your merge requests appear here once GitLab is connected."
            : query.data !== undefined && "Nothing to pick up from your merge requests right now."}
        </div>
      )}
      {loadError && (
        <Alert variant="destructive" className="flex items-center justify-between gap-2">
          <AlertDescription>Couldn’t check GitLab for suggestions.</AlertDescription>
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </Button>
        </Alert>
      )}
      {start.error && (
        <Alert variant="destructive" className="flex items-center justify-between gap-2">
          <AlertDescription>{errorMessage(start.error)}</AlertDescription>
          <Button variant="ghost" size="icon-sm" aria-label="Dismiss error" onClick={start.reset}>
            <XIcon />
          </Button>
        </Alert>
      )}
      {groups.length > 0 && (
        <Card className="gap-0 py-0">
          <ul id="suggested-tasks" className="divide-y">
            {groups.map((group, at) => (
              <li
                key={group.key}
                data-suggestion={group.key}
                aria-current={selected === group.key || undefined}
                className="grid min-w-0 gap-1 px-4 py-3 aria-[current]:bg-muted/60 aria-[current]:shadow-[inset_3px_0_0_var(--foreground)]"
              >
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <h3
                    title={group.title}
                    className="line-clamp-2 min-w-0 text-xs font-medium wrap-anywhere sm:line-clamp-1 sm:text-sm"
                  >
                    {group.title}
                  </h3>
                  <MergeRequestLink group={group} />
                  {group.followUpId && (
                    <Link
                      to={`/tasks/${group.followUpId}`}
                      className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                    >
                      Original task
                    </Link>
                  )}
                </div>
                <ul className="grid min-w-0">
                  {group.issues.map(({ suggestion, index }) => {
                    const kind = kindOf(suggestion);
                    const preview = (
                      <>
                        <SuggestionBadge kind={kind} />
                        <span className="grid min-w-0 pt-0.5 sm:flex-1">
                          <IssuePreview suggestion={suggestion} />
                        </span>
                      </>
                    );
                    const row =
                      "flex min-w-0 flex-1 items-start gap-x-2 gap-y-1 py-1.5 text-left text-xs max-sm:flex-col";
                    return (
                      <li key={kind} className="flex min-w-0 items-start gap-2">
                        {onOpen ? (
                          <button
                            type="button"
                            title={TYPES[kind].open}
                            aria-label={`${TYPES[kind].open} on ${group.project}!${group.number}`}
                            className={cn(
                              row,
                              "-ml-2 cursor-pointer px-2 outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring",
                            )}
                            onClick={() => onOpen(group.key, at)}
                          >
                            {preview}
                          </button>
                        ) : (
                          <div className={row}>{preview}</div>
                        )}
                        <div className="py-0.5">
                          <IssueActions
                            suggestion={suggestion}
                            index={index}
                            actions={actions}
                            compact
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

const AUTOMATIC = [
  {
    kind: "conflict",
    label: "Merge conflicts",
    detail: "Rebase the branch and resolve conflicts with the target branch.",
  },
  {
    kind: "security",
    label: "Failed security checks",
    detail: "Fix the findings from failed security pipeline jobs.",
  },
  {
    kind: "comment",
    label: "Review comments",
    detail: "Address unresolved feedback from reviewers.",
  },
] as const;

/** Opens the automatic MR task settings. Each change saves as soon as it is made. */
function AutomaticTasks({ query, change }: ReturnType<typeof useSuggestionAutomation>) {
  const enabled = query.data?.enabled ?? [];
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground"
          title="Automatic MR task settings"
        >
          <Settings2Icon />
          Automatic MR tasks
          {query.data && (
            <span className={enabled.length ? "text-foreground" : ""}>
              {enabled.length ? enabled.length + " of 3 on" : "Off"}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Automatic MR tasks</DialogTitle>
          <DialogDescription>
            Check your merge requests every two minutes and start tasks for the issues you select,
            even when signed out. Changes save automatically.
          </DialogDescription>
        </DialogHeader>
        {query.data ? (
          <fieldset disabled={change.isPending} className="grid gap-1 disabled:opacity-60">
            <legend className="sr-only">Automatically start tasks for</legend>
            {AUTOMATIC.map(({ kind, label, detail }) => {
              const Icon = TYPES[kind].icon;
              return (
                <label
                  key={kind}
                  className="flex cursor-pointer items-start gap-3 p-2 select-none hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={enabled.includes(kind)}
                    onChange={(event) =>
                      change.mutate({ kind, enabled: event.currentTarget.checked })
                    }
                  />
                  <span className="grid gap-0.5">
                    <span className="flex items-center gap-2 font-medium">
                      <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                      {label}
                    </span>
                    <span className="text-muted-foreground">{detail}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        ) : (
          <Alert variant="destructive" className="flex items-center justify-between gap-2">
            <AlertDescription>Couldn’t load automatic task settings.</AlertDescription>
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          </Alert>
        )}
      </DialogContent>
    </Dialog>
  );
}

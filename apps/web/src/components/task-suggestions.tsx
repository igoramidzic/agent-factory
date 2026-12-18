import type { SuggestionDto } from "@af/core/api-contract";
import {
  ArrowUpIcon,
  GitMergeConflictIcon,
  GitPullRequestArrowIcon,
  LoaderIcon,
  MessageSquareTextIcon,
  Settings2Icon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useNavigate } from "react-router";
import { GitlabIcon } from "@/components/gitlab-icon";
import { MarkdownPreview } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
  useDismissMergeRequest,
  useStartSuggestion,
  useSuggestionAutomation,
  useSuggestions,
  type SuggestionGroup,
  type SuggestionKind,
} from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

/** The three things a merge request can need, and what a task does about each. */
export const NEEDS: Record<
  SuggestionKind,
  {
    label: string;
    icon: typeof ShieldAlertIcon;
    color: string;
    /** On the button that starts the task. */
    start: string;
    /** After "Start a task to", for screen readers. */
    action: string;
    task: string;
  }
> = {
  conflict: {
    label: "Merge conflict",
    icon: GitMergeConflictIcon,
    color: "text-amber-700 dark:text-amber-300",
    start: "Resolve conflict",
    action: "resolve merge conflicts",
    task: "The agent resolves the conflicts with the target branch, keeps both changes and updates this branch.",
  },
  security: {
    label: "Security",
    icon: ShieldAlertIcon,
    color: "text-rose-700 dark:text-rose-300",
    start: "Fix security check",
    action: "address security findings",
    task: "The agent confirms the finding against the code and applies the smallest safe fix. Checks stay on.",
  },
  comment: {
    label: "Comment",
    icon: MessageSquareTextIcon,
    color: "text-blue-700 dark:text-blue-300",
    start: "Address comments",
    action: "address feedback",
    task: "The agent checks each comment against the code, makes and tests the changes, and replies in every thread.",
  },
};

/** For explaining the kinds, in the tour and in what's new. The list itself has no badges. */
export function SuggestionBadge({ kind }: { kind: SuggestionKind }) {
  const { label, icon: Icon, color } = NEEDS[kind];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 font-medium", color)}>
      <Icon aria-hidden="true" className="size-3.5" /> {label}
    </span>
  );
}

export const threadCount = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

/** Why a merge request is listed, in the fewest words. */
export function reason(suggestion: SuggestionDto) {
  if ("count" in suggestion)
    return suggestion.count === 1 ? "1 review thread" : `${suggestion.count} review threads`;
  // A failed check says what it found, which is the reason to care.
  return suggestion.kind === "conflict"
    ? "Merge conflict"
    : suggestion.summary || "Security check failed";
}

/** What one need comes to, in a few words. */
export function needSummary(suggestion: SuggestionDto) {
  return "count" in suggestion ? `${threadCount(suggestion.count)} to answer` : suggestion.summary;
}

export function MergeRequestName({ group }: { group: SuggestionGroup }) {
  const label = useRepoLabel();
  return (
    <span
      className="inline-flex min-w-0 shrink-0 items-center"
      title={`${group.project}!${group.number}`}
    >
      <GitlabIcon className="mr-1 size-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
      <span className="truncate">{label(group.project)}</span>!{group.number}
    </span>
  );
}

/** Start the next task a merge request needs, or put the merge request away. */
export function useMergeRequestActions() {
  const start = useStartSuggestion();
  const dismiss = useDismissMergeRequest();
  const navigate = useNavigate();
  return {
    start,
    dismiss,
    /** One task at a time on a branch: the most urgent need first. */
    begin: ({ needs }: SuggestionGroup) => {
      const first = needs[0];
      if (first)
        start.mutate(first.suggestion, {
          onSuccess: (task) => void navigate(`/tasks/${task.id}`),
        });
    },
    starting: ({ repoId, number }: SuggestionGroup) =>
      start.isPending && start.variables.repoId === repoId && start.variables.number === number,
  };
}

/** The one thing to press for a merge request. It says what the task will do. */
export function StartButton({
  group,
  actions,
  compact = false,
  variant = "outline",
}: {
  group: SuggestionGroup;
  actions: ReturnType<typeof useMergeRequestActions>;
  /** On a narrow screen, leave the room to the merge request's name. */
  compact?: boolean;
  variant?: "outline" | "default";
}) {
  const first = group.needs[0];
  if (!first) return null;
  const need = NEEDS[kindOf(first.suggestion)];
  const pending = actions.starting(group);
  return (
    <Button
      variant={variant}
      size="sm"
      className="relative"
      aria-label={`Start a task to ${need.action} on ${group.project}!${group.number}`}
      aria-busy={pending}
      disabled={actions.start.isPending}
      onClick={() => actions.begin(group)}
    >
      {pending ? <LoaderIcon className="animate-spin" /> : <ArrowUpIcon />}
      <span className={cn(compact && "max-sm:sr-only")}>{pending ? "Starting…" : need.start}</span>
    </Button>
  );
}

/** The merge request the tour explains, whatever GitLab has for this person. */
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
 * The person's open merge requests that need something: one row and one task for each,
 * however much it needs. Pressing a row opens it beside the page to be read in full.
 * `example`: show the tour's own. The tour keeps the page from being clicked.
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
  const actions = useMergeRequestActions();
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

  const count = groups.length;
  return (
    <section
      className="grid min-w-0 gap-2.5"
      aria-labelledby="suggestions"
      data-tour={example ? "suggestion" : undefined}
    >
      <div className="flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-x-2">
        <h2 id="suggestions" className="flex min-w-0 items-baseline gap-2 text-sm font-medium">
          <span>Suggested from your merge requests</span>
          {count > 0 && (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">{count}</span>
          )}
        </h2>
        {settings && <AutomaticTasks {...automation} />}
      </div>
      {!count && !loadError && (
        <p className="min-h-4 text-xs text-muted-foreground">
          {/* Blank until GitLab answers, so nothing flashes. */}
          {noGitLab
            ? "Connect GitLab and what your merge requests need shows up here."
            : query.data !== undefined && "Nothing to fix on your open merge requests."}
        </p>
      )}
      {loadError && (
        <Alert variant="destructive" className="flex items-center justify-between gap-2">
          <AlertDescription>Couldn’t reach GitLab.</AlertDescription>
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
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
      {count > 0 && (
        // Dashed: not tasks yet, only offers.
        <ul className="divide-y divide-dashed border border-dashed border-foreground/25">
          {groups.map((group, at) => {
            const name = `${group.project}!${group.number}`;
            const comment = group.needs
              .map(({ suggestion }) => suggestion)
              .find((suggestion) => "excerpt" in suggestion);
            const title = "min-w-0 text-left text-xs font-medium wrap-anywhere sm:text-sm";
            return (
              <li
                key={group.key}
                data-suggestion={group.key}
                aria-current={selected === group.key || undefined}
                className="relative grid min-w-0 gap-x-3 gap-y-2 px-4 py-3 transition-colors hover:bg-muted/50 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset aria-[current]:bg-muted aria-[current]:shadow-[inset_3px_0_0_var(--foreground)] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
              >
                <div className="grid min-w-0 gap-1">
                  <h3 className="flex min-w-0 items-start gap-2 pr-8 sm:pr-0">
                    <GitPullRequestArrowIcon
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                    {onOpen ? (
                      <button
                        type="button"
                        title={group.title}
                        aria-label={`Open ${group.title}, ${name}`}
                        className={cn(
                          title,
                          "cursor-pointer outline-none after:absolute after:inset-0",
                        )}
                        onClick={() => onOpen(group.key, at)}
                      >
                        <span className="line-clamp-2 sm:line-clamp-1">{group.title}</span>
                      </button>
                    ) : (
                      <span className={cn(title, "line-clamp-2 sm:line-clamp-1")}>
                        {group.title}
                      </span>
                    )}
                  </h3>
                  <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 pl-6 text-xs text-muted-foreground">
                    <span className="text-foreground/80">
                      {group.needs.map(({ suggestion }) => reason(suggestion)).join(" · ")}
                    </span>
                    <span aria-hidden="true">·</span>
                    <MergeRequestName group={group} />
                  </p>
                  {comment && (
                    <p className="line-clamp-2 pl-6 text-xs text-muted-foreground wrap-anywhere">
                      <span className="text-foreground/80">{comment.author}:</span>{" "}
                      <MarkdownPreview text={comment.excerpt} className="" />
                    </p>
                  )}
                </div>
                {/* Starting is in the panel, after reading what the task would take on. */}
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="relative text-muted-foreground max-sm:absolute max-sm:top-2 max-sm:right-2"
                    aria-label={`Dismiss suggestion for ${name}`}
                    title="Dismiss. It comes back if this merge request needs something new."
                    disabled={actions.starting(group)}
                    onClick={() => actions.dismiss(group)}
                  >
                    <XIcon />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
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
          title="Let Agent Factory start these tasks by itself"
          aria-label="Automatic MR task settings"
        >
          <Settings2Icon />
          Automatic
          {query.data && (
            <span className={enabled.length ? "text-foreground" : ""}>
              {enabled.length ? enabled.length + " of 3 on" : "off"}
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
              const Icon = NEEDS[kind].icon;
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

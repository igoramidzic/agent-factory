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
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { GitlabIcon } from "@/components/gitlab-icon";
import { Markdown } from "@/components/markdown";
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
  useSuggestionAutomation,
  useDismissSuggestion,
  useStartSuggestion,
  useSuggestions,
} from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";
import { useSession } from "@/lib/session";

const PREVIEW = 3;
const TYPES = {
  comment: {
    label: "Comment",
    icon: MessageSquareTextIcon,
    badge: "bg-blue-100 text-blue-800 ring-blue-500/20 dark:bg-blue-400/15 dark:text-blue-200",
    link: "View thread",
    action: "address feedback",
  },
  conflict: {
    label: "Merge conflict",
    icon: GitMergeConflictIcon,
    badge: "bg-amber-100 text-amber-900 ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-200",
    link: "View MR",
    action: "resolve merge conflicts",
  },
  security: {
    label: "Security",
    icon: ShieldAlertIcon,
    badge: "bg-rose-100 text-rose-800 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-200",
    link: "View report",
    action: "address security findings",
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

function SuggestionDetails({ suggestion }: { suggestion: SuggestionDto }) {
  const { title, project, number, followUpId } = suggestion;
  const label = useRepoLabel();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1">
      <h3
        title={title}
        className="line-clamp-2 text-xs font-medium wrap-anywhere sm:line-clamp-1 sm:text-sm"
      >
        {title}
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <SuggestionBadge kind={suggestion.kind ?? "comment"} />
        <span className="inline-flex min-w-0 items-center" title={`${project}!${number}`}>
          <GitlabIcon className="mr-1 size-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
          <span className="truncate">{label(project)}</span>!{number}
        </span>
        {"count" in suggestion && (
          <span>{suggestion.count === 1 ? "1 thread" : `${suggestion.count} threads`}</span>
        )}
        {followUpId && (
          <Link to={`/tasks/${followUpId}`} className="hover:text-foreground hover:underline">
            Original task
          </Link>
        )}
      </div>
      {"excerpt" in suggestion ? (
        <div className="flex min-w-0 items-start gap-1.5 text-xs">
          <span className="max-w-1/3 shrink-0 truncate font-medium">@{suggestion.author}</span>
          <Markdown text={suggestion.excerpt} compact className="max-h-20 overflow-auto" />
        </div>
      ) : (
        <p className="truncate text-xs">{suggestion.summary}</p>
      )}
    </div>
  );
}

/** The suggestion the tour explains, whatever GitLab has for this person. */
const EXAMPLE: SuggestionDto = {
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
};

/** `example`: show the tour's own suggestion. The tour keeps the page from being clicked. */
export function TaskSuggestions({ example = false }: { example?: boolean }) {
  const query = useSuggestions();
  const start = useStartSuggestion();
  const dismiss = useDismissSuggestion();
  const navigate = useNavigate();
  const automation = useSuggestionAutomation();
  const { suggestionsAvailable } = useSession();
  const [expanded, setExpanded] = useState(false);
  const found = gitlabUnavailable(query.error) ? [] : (query.data?.suggestions ?? []);
  const suggestions = example ? [EXAMPLE] : found;
  const loadError = !example && query.error && !gitlabUnavailable(query.error);
  // The tour shows its own suggestion and keeps real settings out of reach.
  const settings =
    !example &&
    (automation.query.data !== undefined ||
      (automation.query.error && !gitlabUnavailable(automation.query.error)));
  // Always on the page, even empty or with no GitLab to check.
  const noGitLab = suggestionsAvailable === false || gitlabUnavailable(query.error);

  const remaining = suggestions.length - PREVIEW;
  const canExpand = remaining > 1;
  const visible = canExpand && !expanded ? suggestions.slice(0, PREVIEW) : suggestions;

  return (
    <section
      className="grid min-w-0 animate-reveal gap-2.5 motion-reduce:animate-none"
      aria-labelledby="suggestions"
      data-tour={example ? "suggestion" : undefined}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2 id="suggestions" className="text-sm font-medium">
          Suggestions
        </h2>
        {settings && <AutomaticTasks {...automation} />}
      </div>
      {!suggestions.length && !loadError && (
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
      {suggestions.length > 0 && (
        <Card className="gap-0 bg-[color-mix(in_oklab,var(--card),var(--color-slate-400)_12%)] py-0">
          <ul id="suggested-tasks" className="divide-y divide-foreground/10">
            {visible.map((suggestion, index) => {
              const { repoId, project, number, followUpId } = suggestion;
              const kind = suggestion.kind ?? "comment";
              const type = TYPES[kind];
              const starting =
                start.isPending &&
                start.variables.repoId === repoId &&
                start.variables.number === number;
              const pending = starting && (start.variables.kind ?? "comment") === kind;
              const action = followUpId ? "Follow up" : "Start task";
              const Icon = followUpId ? CornerDownRightIcon : ArrowUpIcon;
              return (
                <li
                  key={`${repoId}!${number}:${kind}`}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center"
                >
                  <SuggestionDetails suggestion={suggestion} />
                  <div className="col-span-full flex flex-wrap items-center gap-2 sm:col-span-1 sm:col-start-2">
                    <Button
                      asChild
                      variant="ghost"
                      size="sm"
                      className="text-foreground/75 hover:bg-violet-500/10 dark:hover:bg-violet-400/15"
                    >
                      <a
                        href={suggestion.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${type.link} on GitLab for ${project}!${number}`}
                      >
                        {type.link} <ArrowUpRightIcon data-icon="inline-end" />
                      </a>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="border-violet-400/30 bg-violet-500/15 text-violet-800 hover:bg-violet-500/25 dark:text-violet-200"
                      aria-label={`${action} to ${type.action} on ${project}!${number}`}
                      aria-busy={pending}
                      disabled={start.isPending}
                      onClick={() =>
                        start.mutate(suggestion, {
                          onSuccess: (task) => void navigate(`/tasks/${task.id}`),
                        })
                      }
                    >
                      {pending ? <LoaderIcon className="animate-spin" /> : <Icon />}
                      {pending ? "Starting…" : action}
                    </Button>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="col-start-2 row-start-1 text-muted-foreground hover:bg-violet-500/10 sm:col-start-3 dark:hover:bg-violet-400/15"
                    aria-label={`Dismiss ${kind === "comment" ? "" : type.label.toLowerCase() + " "}suggestion for ${project}!${number}`}
                    title="Dismiss suggestion"
                    disabled={starting}
                    onClick={() => dismiss(suggestion, index)}
                  >
                    <XIcon />
                  </Button>
                </li>
              );
            })}
          </ul>
          {canExpand && (
            <Button
              variant="ghost"
              className="h-10 border-t-foreground/10 text-muted-foreground"
              aria-controls="suggested-tasks"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show less" : `Show ${remaining} more`}
            </Button>
          )}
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

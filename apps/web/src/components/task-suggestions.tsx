import type { SuggestionDto } from "@af/core/api-contract";
import {
  ChevronRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CornerDownRightIcon,
  GitMergeConflictIcon,
  LoaderIcon,
  MessageSquareCodeIcon,
  MessageSquareTextIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import {
  useSuggestionAutomation,
  useDismissSuggestion,
  useStartSuggestion,
  useSuggestions,
} from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";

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

function SuggestionDetails({ suggestion }: { suggestion: SuggestionDto }) {
  const { title, project, number, followUpId } = suggestion;
  const { label, icon: Icon, badge } = TYPES[suggestion.kind ?? "comment"];
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1">
      <h3
        title={title}
        className="line-clamp-2 text-xs font-medium wrap-anywhere sm:line-clamp-1 sm:text-sm"
      >
        {title}
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span
          className={`inline-flex h-5 shrink-0 items-center gap-1 px-1.5 font-medium ring-1 ring-inset ${badge}`}
        >
          <Icon aria-hidden="true" className="size-3" /> {label}
        </span>
        <span className="inline-flex min-w-0" title={`${project}!${number}`}>
          <span className="truncate">{project}</span>!{number}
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
      <p className="truncate text-xs">
        {"excerpt" in suggestion ? (
          <>
            <span className="inline-block max-w-1/3 truncate align-bottom font-medium">
              @{suggestion.author}
            </span>{" "}
            {suggestion.excerpt}
          </>
        ) : (
          suggestion.summary
        )}
      </p>
    </div>
  );
}

export function TaskSuggestions() {
  const query = useSuggestions();
  const start = useStartSuggestion();
  const dismiss = useDismissSuggestion();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const suggestions = gitlabUnavailable(query.error) ? [] : (query.data?.suggestions ?? []);
  const loadError = query.error && !gitlabUnavailable(query.error);
  if (!suggestions.length && !loadError && !start.error) return null;

  const remaining = suggestions.length - PREVIEW;
  const canExpand = remaining > 1;
  const visible = canExpand && !expanded ? suggestions.slice(0, PREVIEW) : suggestions;

  return (
    <section
      className="grid min-w-0 animate-reveal gap-2.5 motion-reduce:animate-none"
      aria-labelledby="suggestions"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="suggestions" className="flex items-center gap-2 text-sm font-medium">
          <MessageSquareCodeIcon className="size-4 text-muted-foreground" /> Suggestions
        </h2>
        {suggestions.length > 0 && (
          <p id="suggestion-action" className="text-xs text-muted-foreground">
            {suggestions.every((s) => "noteId" in s)
              ? "Address feedback and reply on the existing merge request."
              : "Update the existing merge request."}
          </p>
        )}
      </div>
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
                      aria-describedby="suggestion-action"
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

export function AutomaticTasks() {
  const { query, change } = useSuggestionAutomation();
  if (!query.data) {
    if (query.error && !gitlabUnavailable(query.error))
      return (
        <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
          Retry loading automatic task settings
        </Button>
      );
    return null;
  }
  const { enabled } = query.data;
  return (
    <details className="group min-w-0 text-xs">
      <summary className="flex w-fit cursor-pointer items-center gap-2 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRightIcon aria-hidden="true" className="size-4 group-open:rotate-90" />
        Automatic MR tasks
        <span className={enabled.length ? "text-foreground" : ""}>
          {enabled.length ? enabled.length + " of 3 on" : "Off"}
        </span>
      </summary>
      <div className="mt-3 grid gap-3 border-l pl-4">
        <p className="leading-relaxed text-muted-foreground">
          Check your open merge requests in connected projects about every two minutes, even after
          sign-out. Each check starts at most one task. Tasks can push changes and reply to
          reviewers. They won’t merge requests.
        </p>
        <fieldset
          disabled={change.isPending}
          className="flex flex-wrap gap-x-5 gap-y-2 disabled:opacity-60"
        >
          <legend className="sr-only">Automatically start tasks for</legend>
          {(["conflict", "security", "comment"] as const).map((kind) => {
            const Icon = TYPES[kind].icon;
            return (
              <label key={kind} className="flex cursor-pointer items-center gap-2 py-1">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={enabled.includes(kind)}
                  onChange={(event) =>
                    change.mutate({ kind, enabled: event.currentTarget.checked })
                  }
                />
                <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                {
                  {
                    conflict: "Merge conflicts",
                    security: "Failed security checks",
                    comment: "Review comments",
                  }[kind]
                }
              </label>
            );
          })}
        </fieldset>
      </div>
    </details>
  );
}

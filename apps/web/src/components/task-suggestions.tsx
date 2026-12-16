import type { SuggestionDto } from "@af/core/api-contract";
import {
  ArrowUpIcon,
  CornerDownRightIcon,
  LoaderIcon,
  MessageSquareCodeIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { RepositoryLink } from "@/components/repository-link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { gitlabUnavailable } from "@/hooks/use-gitlab";
import { useDismissSuggestion, useStartSuggestion, useSuggestions } from "@/hooks/use-suggestions";
import { errorMessage } from "@/lib/format";

const PREVIEW = 3;

function Feedback({ suggestion }: { suggestion: SuggestionDto }) {
  const { title, url, project, number, count, followUpId, author, excerpt } = suggestion;
  return (
    <div className="grid min-w-0 gap-1">
      <h3 className="line-clamp-2 text-xs font-medium wrap-anywhere sm:line-clamp-1 sm:text-sm">
        {title}
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <RepositoryLink label={`${project}!${number}`} url={url} compact />
        <span>{count === 1 ? "1 thread" : `${count} threads`}</span>
        {followUpId && (
          <Link to={`/tasks/${followUpId}`} className="hover:text-foreground hover:underline">
            Original task
          </Link>
        )}
      </div>
      <p className="line-clamp-2 text-xs wrap-anywhere">
        <span className="mr-1.5 font-medium">@{author}</span>
        {excerpt}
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
            Address feedback and reply on the existing merge request.
          </p>
        )}
      </div>
      {loadError && (
        <Alert variant="destructive" className="flex items-center justify-between gap-2">
          <AlertDescription>Couldn’t check GitLab for review feedback.</AlertDescription>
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
        <Card className="gap-0 py-0">
          <ul id="suggested-tasks" className="divide-y">
            {visible.map((suggestion, index) => {
              const { repoId, project, number, followUpId } = suggestion;
              const pending =
                start.isPending &&
                start.variables.repoId === repoId &&
                start.variables.number === number;
              const action = followUpId ? "Follow up" : "Start task";
              const Icon = followUpId ? CornerDownRightIcon : ArrowUpIcon;
              return (
                <li
                  key={`${repoId}!${number}`}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center"
                >
                  <Feedback suggestion={suggestion} />
                  <Button
                    variant="secondary"
                    size="sm"
                    className="col-start-1 justify-self-start sm:col-start-2"
                    aria-label={`${action} to address feedback on ${project}!${number}`}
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
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="col-start-2 row-start-1 text-muted-foreground sm:col-start-3"
                    aria-label={`Dismiss suggestion for ${project}!${number}`}
                    title="Dismiss suggestion"
                    disabled={pending}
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
              className="h-10 border-t-border text-muted-foreground"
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

import type { ProjectSuggestion, StartSuggestion } from "@af/core/api-contract";
import { CornerUpRightIcon, LoaderIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSuggestions } from "@/hooks/use-suggestions";

const SHOWN = 4;

/** One line under the chat box. Choosing it starts the chat, so its label says what for. */
export function SuggestionRow({
  suggestion,
  named,
  starting = false,
  disabled = false,
  onStart,
  onDismiss,
}: {
  suggestion: Pick<ProjectSuggestion, "title" | "reason" | "repo" | "request">;
  /** Whether to say which repository it is in. */
  named: boolean;
  starting?: boolean;
  disabled?: boolean;
  onStart: () => void;
  onDismiss: () => void;
}) {
  const { title, reason, repo, request } = suggestion;
  const gitlab = request.provider === "gitlab";
  const number = (gitlab ? "!" : "#") + request.number;
  const Icon = starting ? LoaderIcon : CornerUpRightIcon;
  return (
    <li className="group/suggestion flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-busy={starting}
            onClick={onStart}
            className="flex min-w-0 items-center gap-2 py-1.5 pl-3 text-left outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
          >
            <Icon className={starting ? "size-4 shrink-0 animate-spin" : "size-4 shrink-0"} />
            <span className="truncate">{title}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          collisionPadding={12}
          className="max-w-[min(24rem,calc(100vw-1.5rem))] text-pretty shadow-lg"
        >
          {reason}
        </TooltipContent>
      </Tooltip>
      <a
        href={request.url}
        target="_blank"
        rel="noreferrer"
        title={request.title}
        aria-label={`${gitlab ? "Merge" : "Pull"} request ${number}: ${request.title}`}
        className="shrink-0 px-1 text-xs opacity-70 outline-none hover:text-foreground hover:underline hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {named && repo + " "}
        {number}
      </a>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        aria-label={"Dismiss: " + title}
        onClick={onDismiss}
        className="ml-auto shrink-0 pointer-fine:opacity-0 group-hover/suggestion:opacity-100 group-focus-within/suggestion:opacity-100"
      >
        <XIcon />
      </Button>
    </li>
  );
}

/**
 * What the project's open pull or merge requests need from the person who opened them. They
 * arrive while someone may be typing above, so they take no room and move nothing.
 */
export function ProjectSuggestions({
  projectId,
  repositories,
  model,
  disabled,
}: {
  projectId: string;
  /** How many the project has. */
  repositories: number;
  model: Omit<StartSuggestion, "requestId">;
  disabled: boolean;
}) {
  const { data, start, dismiss } = useSuggestions(projectId);
  const [all, setAll] = useState(false);
  if (!data) return null;
  const { suggestions, checking, checkedAt } = data;
  const shown = all ? suggestions : suggestions.slice(0, SHOWN);
  const more = suggestions.length - shown.length;
  return (
    <div className="h-0 min-w-0">
      {!!shown.length && (
        <ul aria-label="Suggestions" className="grid min-w-0 grid-cols-1 pt-2">
          {shown.map((suggestion) => (
            <SuggestionRow
              key={suggestion.id}
              suggestion={suggestion}
              named={repositories > 1}
              starting={start.isPending && start.variables.id === suggestion.id}
              disabled={disabled || start.isPending}
              onStart={() => start.mutate({ id: suggestion.id, ...model })}
              onDismiss={() => dismiss.mutate(suggestion.id)}
            />
          ))}
        </ul>
      )}
      {more > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="py-1.5 pl-9 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Show {more} more
        </button>
      )}
      {!shown.length && checking && !checkedAt && (
        <p role="status" className="pt-3.5 pl-3 text-xs text-muted-foreground">
          Checking your open requests…
        </p>
      )}
      <div className="h-8" />
    </div>
  );
}

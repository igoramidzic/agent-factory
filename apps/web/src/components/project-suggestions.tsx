import type { ProjectSuggestion, StartSuggestion } from "@af/core/api-contract";
import { CornerUpRightIcon, LoaderIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useSuggestions } from "@/hooks/use-suggestions";
import { cn } from "@/lib/utils";

const SHOWN = 4;
/** Long enough to move across the rows, or click one, without its reason in the way. */
const REASON_AFTER_MS = 600;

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
    <li
      className={cn(
        "group/suggestion relative flex min-w-0 items-center gap-1 text-sm text-muted-foreground transition-opacity",
        starting && "bg-muted text-foreground",
        disabled ? !starting && "opacity-50" : "hover:bg-muted hover:text-foreground",
      )}
    >
      <TooltipProvider delayDuration={REASON_AFTER_MS} disableHoverableContent>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-busy={starting}
              onClick={onStart}
              // The whole row takes the click, apart from the link and button on top of it.
              className="flex min-w-0 cursor-pointer items-center gap-2 py-1.5 pl-3 text-left outline-none after:absolute after:inset-0 focus-visible:text-foreground focus-visible:after:ring-2 focus-visible:after:ring-ring disabled:pointer-events-none"
            >
              <Icon className={starting ? "size-4 shrink-0 animate-spin" : "size-4 shrink-0"} />
              <span className={cn("truncate", starting && "shimmer")}>{title}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="start"
            // Its text starts where the title does.
            alignOffset={23}
            sideOffset={4}
            collisionPadding={12}
            className="block max-w-[min(22rem,calc(100vw-1.5rem))] border bg-popover px-3 py-2.5 text-sm leading-normal text-pretty text-popover-foreground shadow-lg [&_svg]:hidden!"
          >
            {reason}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <a
        href={request.url}
        target="_blank"
        rel="noreferrer"
        title={request.title}
        aria-label={`${gitlab ? "Merge" : "Pull"} request ${number}: ${request.title}`}
        className="relative shrink-0 px-1 text-xs opacity-70 outline-none hover:text-foreground hover:underline hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {named && repo + " "}
        {number}
      </a>
      {starting ? (
        <span role="status" className="ml-auto flex h-7 shrink-0 items-center pr-3 text-xs">
          Starting chat…
        </span>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={"Dismiss: " + title}
          onClick={onDismiss}
          className="relative ml-auto shrink-0 transition-none pointer-fine:opacity-0 group-hover/suggestion:opacity-100 group-focus-within/suggestion:opacity-100 disabled:opacity-0"
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

/**
 * What the project's open pull or merge requests need from the person who opened them. They
 * arrive while someone may be typing above, so they take no room and move nothing.
 * Out of the flow, since even an empty row would add the parent's gap and shift the centered page.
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
    <div className="absolute inset-x-0 top-full pt-2">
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

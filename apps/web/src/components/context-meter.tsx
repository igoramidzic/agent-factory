import type { AgentContext } from "@af/core/api-contract";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const tokens = new Intl.NumberFormat("en-US");
const groups = [
  ["instructions", "Instructions and tool definitions"],
  ["messages", "Prompts and summaries"],
  ["agent", "Agent replies and calls"],
  ["tools", "Tool results"],
] as const;

export function ContextMeter({ context }: { context: AgentContext }) {
  const [open, setOpen] = useState(false);
  const { used, limit, estimated, compacting, role } = context;
  const fill = Math.min(100, (used / limit) * 100);
  const percent = fill > 0 && fill < 1 ? "<1" : fill > 99 && fill < 100 ? ">99" : Math.round(fill);
  const remaining = percent === "<1" ? ">99" : percent === ">99" ? "<1" : 100 - percent;
  const label = `${role === "author" ? "Author" : "Reviewer"} context window`;
  const usage = `${estimated ? "≈ " : ""}${tokens.format(used)} / ${tokens.format(limit)} tokens`;
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label}, ${percent}% used, ${usage}`}
          className="inline-grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={(event) => {
            // Touch has no hover, and Radix normally dismisses on click.
            event.preventDefault();
            setOpen(true);
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            className={cn("size-4 -rotate-90", compacting && "motion-safe:animate-spin")}
          >
            <circle cx="10" cy="10" r="8" opacity="0.2" />
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength="100"
              strokeLinecap="round"
              strokeDasharray="100"
              strokeDashoffset={compacting ? 70 : 100 - fill}
              className={cn(
                "motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300",
                fill >= 90 && "text-warning",
              )}
            />
          </svg>
        </button>
      </TooltipTrigger>
      <TooltipContent
        sideOffset={5}
        collisionPadding={10}
        className="max-w-[calc(100vw-1.25rem)] px-4 py-3 shadow-lg"
      >
        <div className="grid gap-1 text-center tabular-nums">
          <div className="opacity-75">{label}</div>
          <div className="text-sm font-medium">
            {percent}% used ({remaining}% left)
          </div>
          <div>{usage}</div>
          <div className="mt-1 border-t border-current/20 pt-2 text-left opacity-75">
            Estimated breakdown
          </div>
          {groups.map(([key, name]) => (
            <div key={key} className="flex justify-between gap-4">
              <span>{name}</span>
              <span>{tokens.format(context[key])}</span>
            </div>
          ))}
          <div className="mt-1 max-w-60 text-left leading-relaxed opacity-75">
            The agent may summarize earlier work before it reaches this budget.
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

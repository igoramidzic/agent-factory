import type { TaskDto } from "@af/core/api-contract";
import { PlugIcon, ZapIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const ORIGIN = {
  mcp: { label: "MCP", reason: "Started by an agent via MCP", icon: PlugIcon },
  automatic: { label: "Automatic", reason: "Merge request automation", icon: ZapIcon },
};

/** Says so where a task was not started by hand. */
export function TaskOrigin({ task: { startSource } }: { task: TaskDto }) {
  if (!startSource || startSource === "manual") return null;
  const { label, reason, icon: Icon } = ORIGIN[startSource];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={`${label} — ${reason}`}
          className="relative inline-flex cursor-help items-center gap-1 bg-primary/10 px-1.5 py-0.5 font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon className="size-3 shrink-0" aria-hidden="true" />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>{reason}</TooltipContent>
    </Tooltip>
  );
}

import type { AutomationKind, TaskDto } from "@af/core/api-contract";
import { PlugIcon, ZapIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const reasons: Record<AutomationKind, string> = {
  comment: "Review feedback on the merge request",
  conflict: "Merge conflicts on the merge request",
  security: "A failed security check on the merge request",
};

function automationReason(trigger: AutomationKind | undefined) {
  return trigger ? reasons[trigger] : "Merge request automation";
}

function OriginBadge({
  label,
  reason,
}: {
  label: "MCP" | "Automatic" | "Automatic follow-up";
  reason: string;
}) {
  const Icon = label === "MCP" ? PlugIcon : ZapIcon;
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

export function TaskOrigin({ task }: { task: TaskDto }) {
  if (task.workflow === "conversation")
    return (
      <span className="bg-primary/10 px-1.5 py-0.5 font-medium text-primary">Private chat</span>
    );
  return (
    <>
      {task.startSource === "mcp" && (
        <OriginBadge label="MCP" reason="Started by an agent via MCP" />
      )}
      {task.startSource === "automatic" && (
        <OriginBadge label="Automatic" reason={automationReason(task.startTrigger)} />
      )}
      {task.followUpSource === "automatic" && (
        <OriginBadge label="Automatic follow-up" reason={automationReason(task.followUpTrigger)} />
      )}
    </>
  );
}

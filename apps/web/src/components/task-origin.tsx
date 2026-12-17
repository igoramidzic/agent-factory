import type { AutomationKind, TaskDto } from "@af/core/api-contract";
import { ZapIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const reasons: Record<AutomationKind, string> = {
  comment: "Review feedback on the merge request",
  conflict: "Merge conflicts on the merge request",
  security: "A failed security check on the merge request",
};

function Automatic({
  trigger,
  followUp = false,
}: {
  trigger: AutomationKind | undefined;
  followUp?: boolean;
}) {
  const reason = trigger ? reasons[trigger] : "Merge request automation";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={`${followUp ? "Follow-up" : "Task"} started by ${reason}`}
          className="relative inline-flex cursor-help items-center gap-1 bg-primary/10 px-1.5 py-0.5 font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ZapIcon className="size-3" aria-hidden="true" />
          {followUp ? "Automatic follow-up" : "Automatic"}
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>{reason}</TooltipContent>
    </Tooltip>
  );
}

export function TaskOrigin({ task }: { task: TaskDto }) {
  return (
    <>
      {task.startSource === "automatic" && <Automatic trigger={task.startTrigger} />}
      {task.followUpSource === "automatic" && <Automatic trigger={task.followUpTrigger} followUp />}
    </>
  );
}

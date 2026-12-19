import type { TaskDto } from "@af/core/api-contract";
import {
  BanIcon,
  CircleCheckIcon,
  Clock3Icon,
  CircleHelpIcon,
  ActivityIcon,
  OctagonXIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Status = TaskDto["status"];

/**
 * A state is never told by colour alone: each has its own icon and word.
 * Status colours mean status only.
 */
export const STATUS: Record<Status, { label: string; icon: LucideIcon; chip: string }> = {
  queued: {
    label: "Pending",
    icon: Clock3Icon,
    chip: "bg-muted text-muted-foreground",
  },
  running: {
    label: "Working",
    icon: ActivityIcon,
    chip: "bg-info/10 text-info",
  },
  awaiting_input: {
    label: "Needs input",
    icon: CircleHelpIcon,
    chip: "bg-primary/10 text-primary",
  },
  completed: {
    label: "Done",
    icon: CircleCheckIcon,
    chip: "bg-positive/10 text-positive",
  },
  failed: {
    label: "Failed",
    icon: OctagonXIcon,
    chip: "bg-negative/10 text-negative",
  },
  cancelled: {
    label: "Cancelled",
    icon: BanIcon,
    chip: "bg-muted text-muted-foreground",
  },
};

/** A queued task whose container is on its way: no longer waiting for room. */
const STARTING = { label: "In progress", chip: STATUS.running.chip };

/**
 * The status as a tinted chip with its icon and word. `starting`: queued, but its
 * container is already starting, so it reads as under way rather than waiting.
 */
export function StatusBadge({
  status,
  starting = false,
  mine = true,
  compact = false,
  className,
}: {
  status: Status;
  starting?: boolean;
  mine?: boolean;
  /** On a narrow screen, only the icon is drawn. The word stays for screen readers. */
  compact?: boolean;
  className?: string;
}) {
  const shown = starting && status === "queued";
  const Icon = STATUS[shown ? "running" : status].icon;
  const { label, chip } = shown ? STARTING : STATUS[status];
  return (
    <span
      data-slot="status-badge"
      className={cn(
        "inline-flex h-6 w-fit shrink-0 items-center gap-1.5 px-2 text-xs font-medium whitespace-nowrap",
        compact && "max-sm:px-1.5",
        chip,
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className={cn(compact && "max-sm:sr-only")}>
        {status === "awaiting_input" && !mine ? "Waiting" : label}
      </span>
    </span>
  );
}

import type { TaskDto } from "@af/core/api-contract";
import {
  BanIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Status = TaskDto["status"];

/**
 * A state is never told by colour alone: each has its own icon and word.
 * Status colours mean status only.
 */
export const STATUS: Record<
  Status,
  { label: string; icon: LucideIcon; text: string; chip: string; spin?: true }
> = {
  queued: {
    label: "Queued",
    icon: CircleDashedIcon,
    text: "text-muted-foreground",
    chip: "bg-muted text-muted-foreground",
  },
  running: {
    label: "Working",
    icon: LoaderCircleIcon,
    text: "text-info",
    chip: "bg-info/10 text-info",
    spin: true,
  },
  awaiting_input: {
    label: "Needs you",
    icon: CircleHelpIcon,
    text: "text-warning",
    chip: "bg-warning/10 text-warning",
  },
  completed: {
    label: "Done",
    icon: CircleCheckIcon,
    text: "text-positive",
    chip: "bg-positive/10 text-positive",
  },
  failed: {
    label: "Failed",
    icon: OctagonXIcon,
    text: "text-negative",
    chip: "bg-negative/10 text-negative",
  },
  cancelled: {
    label: "Cancelled",
    icon: BanIcon,
    text: "text-muted-foreground",
    chip: "bg-muted text-muted-foreground",
  },
};

/** `still`: for a count of none, where a turning wheel would say something is under way. */
export function StatusIcon({
  status,
  still = false,
  className,
}: {
  status: Status;
  still?: boolean;
  className?: string;
}) {
  const { icon: Icon, text, spin } = STATUS[status];
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", text, spin && !still && "animate-spin", className)}
    />
  );
}

/** A queued task whose container is on its way: no longer waiting for room. */
const STARTING = { label: "Starting", chip: STATUS.running.chip };

/**
 * The status as a tinted chip with its icon and word. `starting`: queued, but its
 * container is already starting, so it reads as under way rather than waiting.
 */
export function StatusBadge({
  status,
  starting = false,
  className,
}: {
  status: Status;
  starting?: boolean;
  className?: string;
}) {
  const shown = starting && status === "queued";
  const { label, chip } = shown ? STARTING : STATUS[status];
  return (
    <span
      data-slot="status-badge"
      className={cn(
        "inline-flex h-6 w-fit shrink-0 items-center gap-1.5 px-2 text-xs font-medium whitespace-nowrap",
        chip,
        className,
      )}
    >
      <StatusIcon status={shown ? "running" : status} className="text-current" />
      {label}
    </span>
  );
}

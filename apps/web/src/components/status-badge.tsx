import type { TaskDto } from "@af/core/api-contract";
import {
  BanIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  LoaderIcon,
  MessageCircleQuestionIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Status = TaskDto["status"];

/** A state is never told by colour alone: each has its own icon and its name beside it. */
export const STATUS: Record<
  Status,
  { label: string; icon: LucideIcon; tone: string; spin?: true }
> = {
  queued: { label: "Queued", icon: ClockIcon, tone: "text-muted-foreground" },
  running: {
    label: "Working",
    icon: LoaderIcon,
    tone: "text-sky-600 dark:text-sky-400",
    spin: true,
  },
  awaiting_input: {
    label: "Needs you",
    icon: MessageCircleQuestionIcon,
    tone: "text-amber-600 dark:text-amber-400",
  },
  completed: {
    label: "Completed",
    icon: CircleCheckIcon,
    tone: "text-emerald-600 dark:text-emerald-400",
  },
  failed: { label: "Failed", icon: CircleXIcon, tone: "text-red-600 dark:text-red-400" },
  cancelled: { label: "Cancelled", icon: BanIcon, tone: "text-muted-foreground" },
};

export function StatusBadge({ status, className }: { status: Status; className?: string }) {
  const { label, icon: Icon, tone, spin } = STATUS[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border bg-background px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <Icon className={cn("size-3.5", tone, spin && "animate-spin [animation-duration:2s]")} />
      {label}
    </span>
  );
}

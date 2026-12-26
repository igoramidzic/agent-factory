import type { TaskDto } from "@af/core/api-contract";
import {
  ActivityIcon,
  BanIcon,
  CircleCheckIcon,
  Clock3Icon,
  OctagonXIcon,
  type LucideIcon,
} from "lucide-react";

/** Each state has its own icon and word, so none is told by colour alone. */
export const STATUS: Record<TaskDto["status"], { label: string; icon: LucideIcon }> = {
  queued: { label: "Pending", icon: Clock3Icon },
  running: { label: "Working", icon: ActivityIcon },
  completed: { label: "Done", icon: CircleCheckIcon },
  failed: { label: "Failed", icon: OctagonXIcon },
  cancelled: { label: "Cancelled", icon: BanIcon },
};

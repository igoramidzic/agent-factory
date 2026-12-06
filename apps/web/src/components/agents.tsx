import { CompassIcon, PencilLineIcon, ScanSearchIcon, type LucideIcon } from "lucide-react";
import { AGENT_ROLES, type Activity, type AgentRole } from "@/lib/activity";
import { cn } from "@/lib/utils";

export const AGENTS: Record<AgentRole, { label: string; does: string; icon: LucideIcon }> = {
  resolver: { label: "Resolver", does: "Finds the repository", icon: CompassIcon },
  author: { label: "Author", does: "Writes the change", icon: PencilLineIcon },
  reviewer: { label: "Reviewer", does: "Challenges the change", icon: ScanSearchIcon },
};

export function AgentLabel({
  role,
  className,
}: {
  role: AgentRole | undefined;
  className?: string;
}) {
  if (!role) return null;
  const { label, icon: Icon } = AGENTS[role];
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", className)}>
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

/** The three agents of a task, with the one at work lit. */
export function AgentRoster({ activity, working }: { activity: Activity; working: boolean }) {
  return (
    <ul className="grid grid-cols-3 gap-1.5">
      {AGENT_ROLES.map((role) => {
        const { label, icon: Icon } = AGENTS[role];
        const active = working && activity.agent === role;
        const calls = activity.callsBy[role];
        return (
          <li
            key={role}
            className={cn(
              "flex items-center gap-2 rounded-md border px-2 py-1.5",
              active ? "border-sky-500/60 bg-sky-500/5" : "text-muted-foreground",
            )}
          >
            <span className="relative flex">
              <Icon className={cn("size-4", active && "text-sky-600 dark:text-sky-400")} />
              {active && (
                <span className="absolute -top-0.5 -right-0.5 size-1.5 animate-ping rounded-full bg-sky-500" />
              )}
            </span>
            <span className="min-w-0">
              <span
                className={cn("block truncate text-xs font-medium", active && "text-foreground")}
              >
                {label}
              </span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {active
                  ? "working"
                  : calls > 0
                    ? `${calls} tool call${calls === 1 ? "" : "s"}`
                    : "idle"}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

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
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", className)}>
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

/** The three agents of a task, one a row, with the one at work lit. */
export function AgentRoster({ activity, working }: { activity: Activity; working: boolean }) {
  return (
    <ul className="grid gap-2">
      {AGENT_ROLES.map((role) => {
        const { label, does, icon: Icon } = AGENTS[role];
        const active = working && activity.agent === role;
        const calls = activity.callsBy[role];
        return (
          <li key={role} className="flex items-center gap-2.5 text-xs" title={does}>
            <Icon
              className={cn("size-4 shrink-0", active ? "text-info" : "text-muted-foreground")}
            />
            <span className={cn("font-medium", !active && calls === 0 && "text-muted-foreground")}>
              {label}
            </span>
            <span className="ml-auto flex items-center gap-1.5 text-muted-foreground tabular-nums">
              {active ? (
                <>
                  <span className="size-1.5 animate-pulse bg-info" />
                  <span className="text-info">Working</span>
                </>
              ) : calls > 0 ? (
                `${calls} ${calls === 1 ? "call" : "calls"}`
              ) : (
                "—"
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

import { CodeXmlIcon, ScanSearchIcon, type LucideIcon } from "lucide-react";
import type { AgentRole } from "@/lib/activity";
import { cn } from "@/lib/utils";

const AGENTS: Record<AgentRole, { label: string; icon: LucideIcon }> = {
  author: { label: "Coding agent", icon: CodeXmlIcon },
  reviewer: { label: "Review agent", icon: ScanSearchIcon },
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

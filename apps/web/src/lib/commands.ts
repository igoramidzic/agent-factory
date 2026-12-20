import { SquarePenIcon, type LucideIcon } from "lucide-react";

export interface SlashCommand {
  name: string;
  label: string;
  keywords?: string[];
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
}

/** Keep name matches ahead of aliases so short commands keep their usual Enter action. */
export function matchSlashCommands(commands: SlashCommand[], value: string) {
  if (!value.startsWith("/")) return [];
  const query = value.slice(1).toLowerCase();
  const names: SlashCommand[] = [];
  const aliases: SlashCommand[] = [];
  for (const command of commands) {
    if (command.name.slice(1).startsWith(query)) names.push(command);
    else if (command.keywords?.some((word) => word.startsWith(query))) aliases.push(command);
  }
  return [...names, ...aliases];
}

/** Destinations shared by the command palette and the message box. */
export function navigationCommands(go: (to: string) => void) {
  return [
    {
      name: "/new",
      label: "New chat",
      keywords: ["go to tasks", "go to your tasks", "start a task", "home", "compose"],
      icon: SquarePenIcon,
      run: () => go("/tasks"),
    },
  ];
}

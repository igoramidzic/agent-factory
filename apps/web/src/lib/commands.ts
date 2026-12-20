import { SquarePenIcon, type LucideIcon } from "lucide-react";

export interface SlashCommand {
  name: string;
  label: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
}

/** Destinations shared by the command palette and the message box. */
export function navigationCommands(go: (to: string) => void) {
  return [
    {
      name: "/new",
      label: "New chat",
      keywords: ["go to tasks", "go to your tasks", "start a task", "home"],
      icon: SquarePenIcon,
      run: () => go("/tasks"),
    },
  ];
}

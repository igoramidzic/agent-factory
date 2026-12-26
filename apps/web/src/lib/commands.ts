import type { ChatCommand } from "@af/core/api-contract";
import { SquarePenIcon, type LucideIcon } from "lucide-react";

export interface SlashCommand {
  /** One of the names no skill can take. */
  name: `/${ChatCommand}`;
  label: string;
  keywords?: string[];
  /** It can also start a message, which goes on after it. */
  takesWords?: true;
  /** It is on, so choosing it turns it off instead of starting a message. */
  on?: boolean;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
}

/**
 * Finds commands by any part of their name, so /request finds create-pull-request. The first one
 * runs on Enter, so the closest matches lead: a name that starts with the text, then a word in a
 * name, then an alias, then the text anywhere.
 */
export function matchSlashCommands<Item extends { name: string; keywords?: string[] }>(
  commands: Item[],
  value: string,
) {
  if (!value.startsWith("/")) return [];
  const query = value.slice(1).toLowerCase();
  function rank({ name, keywords = [] }: Item) {
    const own = name.slice(1);
    if (own.startsWith(query)) return 0;
    if (own.includes("-" + query)) return 1;
    if (keywords.some((word) => word.startsWith(query))) return 2;
    if (own.includes(query)) return 3;
    return keywords.some((word) => word.includes(query)) ? 4 : 5;
  }
  const ranked = commands.map((command) => ({ command, rank: rank(command) }));
  return ranked
    .filter((match) => match.rank < 5)
    .sort((a, b) => a.rank - b.rank)
    .map((match) => match.command);
}

/** Destinations shared by the command palette and the message box. */
export function navigationCommands(go: (to: string) => void) {
  return [
    {
      name: "/new" as const,
      label: "New chat",
      keywords: ["go to tasks", "go to your tasks", "start a task", "home", "compose"],
      icon: SquarePenIcon,
      run: () => go("/"),
    },
  ];
}

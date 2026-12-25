import { BrainIcon, PuzzleIcon, ScrollTextIcon, SettingsIcon, type LucideIcon } from "lucide-react";

/** The settings pages, listed in the sidebar while one of them is open. */
export const SETTINGS_SECTIONS: readonly {
  to: string;
  label: string;
  icon: LucideIcon;
}[] = [
  { to: "/settings", label: "General", icon: SettingsIcon },
  { to: "/settings/memory", label: "Memory", icon: BrainIcon },
  { to: "/settings/skills", label: "Skills", icon: ScrollTextIcon },
  { to: "/settings/plugins", label: "Plugins", icon: PuzzleIcon },
];

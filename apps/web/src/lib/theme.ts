import { store, stored } from "@/lib/storage";

const DARK_PRESETS = [
  "nord",
  "dracula",
  "gruvbox",
  "tokyo-night",
  "everforest",
  "monokai",
  "lagoon",
  "mulberry",
] as const;
export const THEMES = [
  "light",
  "dark",
  "solarized",
  "mint",
  "github-light",
  "lavender",
  "terracotta",
  ...DARK_PRESETS,
] as const;
export const THEME_OPTIONS = ["system", ...THEMES] as const;
export type Theme = (typeof THEME_OPTIONS)[number];

export const THEME_LABELS: Record<Theme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
  solarized: "Solarized Light",
  mint: "Mint",
  "github-light": "GitHub Light",
  lavender: "Lavender",
  terracotta: "Terracotta",
  nord: "Nord",
  dracula: "Dracula",
  gruvbox: "Gruvbox",
  "tokyo-night": "Tokyo Night",
  everforest: "Everforest",
  monokai: "Monokai",
  lagoon: "Lagoon",
  mulberry: "Mulberry",
};

export function isTheme(value: string | undefined): value is Theme {
  return THEME_OPTIONS.some((theme) => theme === value);
}

/** Drop retired choices before next-themes applies a class to the document. */
export function restoreTheme() {
  const saved = stored("theme");
  if (saved !== null && !isTheme(saved)) store("theme", null);
}

export function isDarkTheme(theme: string | undefined): boolean {
  return theme === "dark" || DARK_PRESETS.some((name) => name === theme);
}

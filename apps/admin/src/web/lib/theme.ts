import { useSyncExternalStore } from "react";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Not that of the chats, which can come from the same origin and have more themes. */
const KEY = "admin-theme";
const system = () => window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
let chosen: Theme | undefined;

function theme(): Theme {
  try {
    chosen ??= THEMES.find((name) => name === localStorage.getItem(KEY));
  } catch {
    // Without storage, the choice lasts as long as the page.
  }
  return (chosen ??= "system");
}

function show() {
  const dark = theme() === "dark" || (theme() === "system" && system().matches);
  document.documentElement.className = dark ? "dark" : "light";
}

/** Shows what was chosen before. Without a choice, the page follows the system. */
export function startTheme() {
  show();
  system().addEventListener("change", show);
}

export function setTheme(next: Theme) {
  chosen = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // As above.
  }
  show();
  for (const listener of listeners) listener();
}

export const useTheme = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, theme);

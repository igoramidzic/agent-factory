import { afterEach, expect, it, vi } from "vitest";
import { isDarkTheme, restoreTheme, THEME_OPTIONS } from "../src/lib/theme";

afterEach(() => vi.unstubAllGlobals());

it("uses dark styling for all dark surfaces", () => {
  expect(THEME_OPTIONS.filter(isDarkTheme)).toEqual([
    "dark",
    "nord",
    "dracula",
    "gruvbox",
    "tokyo-night",
    "everforest",
    "monokai",
    "lagoon",
    "mulberry",
  ]);
  expect(THEME_OPTIONS.filter((name) => !isDarkTheme(name))).toEqual([
    "system",
    "light",
    "solarized",
    "mint",
    "github-light",
    "lavender",
    "terracotta",
  ]);
  expect(isDarkTheme(undefined)).toBe(false);
});

it.each(["midnight", "pink"])("falls back to system for a saved %s theme", (saved) => {
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => saved, removeItem });
  restoreTheme();
  expect(removeItem).toHaveBeenCalledWith("theme");
});

it("keeps supported choices and works without storage", () => {
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => "nord", removeItem });
  restoreTheme();
  expect(removeItem).not.toHaveBeenCalled();
  vi.stubGlobal("localStorage", undefined);
  expect(restoreTheme).not.toThrow();
});

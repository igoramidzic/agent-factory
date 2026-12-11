/** Color schemes offered in the theme picker, besides "system". */
export const THEMES = ["light", "dark", "midnight", "pink"] as const;

export type ThemeName = (typeof THEMES)[number];

/** Schemes built on dark surfaces; they also turn on the `dark:` variant. */
const DARK_THEMES: readonly string[] = ["dark", "midnight"];

/** Whether a resolved theme name draws on dark surfaces. */
export function isDarkTheme(theme: string | undefined): boolean {
  return theme !== undefined && DARK_THEMES.includes(theme);
}

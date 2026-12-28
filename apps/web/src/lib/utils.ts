export { cn } from "cn";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Shortcuts use the command key here. */
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether a dialog or a menu stands in front of the page. */
export const isCovered = () =>
  !!document.querySelector(
    ":is([role=dialog],[role=alertdialog],[role=menu]):not([data-state=closed])",
  );

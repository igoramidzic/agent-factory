/** Which groups of the navigation somebody has opened or closed. All others go by themselves. */

import { useSyncExternalStore } from "react";

type Folds = Record<string, boolean>;

const KEY = "admin-navigation";
const listeners = new Set<() => void>();
let folds: Folds | undefined;

function current(): Folds {
  if (folds) return folds;
  folds = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    for (const [id, open] of Object.entries(stored ?? {}))
      if (typeof open === "boolean") folds[id] = open;
  } catch {
    // Without storage, it lasts as long as the page. What cannot be read is no choice.
  }
  return folds;
}

function save(next: Folds) {
  folds = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // As above.
  }
  for (const listener of listeners) listener();
}

export const setFold = (id: string, open: boolean) => save({ ...current(), [id]: open });

/** Somebody goes there, so what they closed before opens again. */
export function unfold(id: string) {
  if (current()[id] !== false) return;
  const { [id]: _, ...others } = current();
  save(others);
}

/** Reads the stored choices afresh. */
export function resetFolds() {
  folds = undefined;
}

/** True: opened. False: closed. Undefined: nobody has chosen. */
export const useFolds = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, current);

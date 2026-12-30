import { useSyncExternalStore } from "react";

/**
 * What this browser keeps between visits, or in `sessionStorage` until the tab closes. It can be
 * off, as in a private window, or full. Nothing here throws then: the page works, and forgets.
 */
type Area = "localStorage" | "sessionStorage";

export function stored(key: string, area: Area = "localStorage"): string | null {
  try {
    return globalThis[area].getItem(key);
  } catch {
    return null;
  }
}

/** The same for what was stored as JSON. Null too when something else is there. */
export function storedJson(key: string, area?: Area): unknown {
  try {
    return JSON.parse(stored(key, area) ?? "null");
  } catch {
    return null;
  }
}

/** Keeps a value, or forgets it with null. Returns whether the browser will remember. */
export function store(key: string, value: string | null, area: Area = "localStorage"): boolean {
  try {
    if (value === null) globalThis[area].removeItem(key);
    else globalThis[area].setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Changed in another tab.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Something stored, read again when another tab stores it or this one says so. */
export const useStored = (read: () => string | null) =>
  useSyncExternalStore(subscribe, read, () => null);

/** Has everything that `useStored` shows read again. */
export function storedChanged() {
  for (const listener of listeners) listener();
}

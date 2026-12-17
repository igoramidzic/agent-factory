import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

export const KINDS = ["new", "improved", "fixed"] as const;

/** Where an entry's button leads: an overlay the shell owns, or a page. */
export type ChangelogTarget = "palette" | "connect" | `/${string}`;

/** What a file in `entries` exports as `entry`. */
export interface ChangelogNote {
  kind: (typeof KINDS)[number];
  /** Later releases of the same kind on the same day come first. Defaults to 1. */
  sequence?: number;
  icon: LucideIcon;
  /** What changed for the person, in a few words. */
  title: string;
  /** One sentence for the preview and the list. */
  summary: string;
  /** What to know once they open it. */
  points: readonly string[];
  /** A small working version of the feature, drawn with the app's own components. */
  Demo?: ComponentType;
  action?: { label: string; to: ChangelogTarget };
}

export interface ChangelogEntry extends ChangelogNote {
  /** The file's name, `YYYY-MM-DD-short-name`. It is also what browsers remember as seen. */
  id: string;
  /** `YYYY-MM-DD` */
  date: string;
}

/** Newest day first. Within a day, new features come before improvements and fixes. */
export function sortEntries(entries: readonly ChangelogEntry[]): ChangelogEntry[] {
  return [...entries].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
      (b.sequence ?? 1) - (a.sequence ?? 1) ||
      a.id.localeCompare(b.id),
  );
}

// One file per entry, so changes made at the same time never conflict over a shared list.
const files = import.meta.glob<ChangelogNote>("./entries/*.tsx", { eager: true, import: "entry" });

export const CHANGELOG: readonly ChangelogEntry[] = sortEntries(
  Object.entries(files).map(([path, note]) => {
    const id = path.slice(path.lastIndexOf("/") + 1, -".tsx".length);
    return { ...note, id, date: id.slice(0, 10) };
  }),
);

export function changelogKey(base: string, email: string) {
  return `agent-factory.changelog:${base}:${email.toLowerCase()}`;
}

/** The ids of the entries seen in this browser, or null when it has never shown any. */
export function readSeen(key: string): string[] | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : null;
  } catch {
    return null;
  }
}

/**
 * Every id is kept, not only the latest: entries can land out of order, and a deploy
 * that is rolled back and forward again must not announce the same things twice.
 */
export function writeSeen(key: string, ids: readonly string[]): string[] {
  const all = [...new Set([...(readSeen(key) ?? []), ...ids])];
  try {
    localStorage.setItem(key, JSON.stringify(all));
  } catch {
    // Without storage they stay seen until the page is reloaded.
  }
  return all;
}

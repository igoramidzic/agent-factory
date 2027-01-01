/** Helpers that know nothing of this app. */

export { cn } from "cn";

/** The rows with the same key, in the order in which each came first. */
export function grouped<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

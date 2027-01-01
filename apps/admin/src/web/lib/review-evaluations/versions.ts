/** What people call a version of the instructions. Nobody names one, so it goes by its day. */

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { KnownVersion } from "@af/admin-api";
import { get, type Json } from "../api";
import { formatDate } from "../format";

export type NameOf = (version: string) => string;

/**
 * "30 Dec 2026" for what was new on that day, and "30 Dec 2026 (2)" for the second one of that day.
 * The reviewer and the judge are counted apart. `versions` has the oldest first.
 */
export function versionNames(versions: Json<KnownVersion>[]): NameOf {
  const names = new Map<string, string>();
  const days = new Map<string, number>();
  for (const { version, for: whom, since } of versions) {
    const day = formatDate(since, { year: "numeric" });
    const nth = (days.get(`${whom} ${day}`) ?? 0) + 1;
    days.set(`${whom} ${day}`, nth);
    names.set(version, nth > 1 ? `${day} (${nth})` : day);
  }
  // The number is what tells one from another in any case.
  return (version) => names.get(version) ?? version;
}

/** Null while they load. */
export function useVersionNames(): NameOf | null {
  const { data, isPending } = useQuery({
    queryKey: ["/evaluations/versions"],
    queryFn: ({ signal }) => get<KnownVersion[]>("/evaluations/versions", {}, signal),
    // What comes into view can be newer than the last answer.
    staleTime: 0,
  });
  return useMemo(() => (isPending ? null : versionNames(data ?? [])), [data, isPending]);
}

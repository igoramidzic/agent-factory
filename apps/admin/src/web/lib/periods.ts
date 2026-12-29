/** The time that a report is about, and what its days and weeks are called. */

import type { TimeUnit } from "@af/admin-api";
import type { Filters } from "./filters";
import { formatDay } from "./format";
import { ZONE } from "./zone";

/** Up to four weeks go by day. Beyond that a day is too thin a bar, and has too little in it. */
export const TIMES: { value: string; label: string; last: number; unit: TimeUnit }[] = [
  { value: "7d", label: "7 days", last: 7, unit: "day" },
  { value: "14d", label: "14 days", last: 14, unit: "day" },
  { value: "4w", label: "4 weeks", last: 28, unit: "day" },
  { value: "12w", label: "12 weeks", last: 12, unit: "week" },
  { value: "26w", label: "26 weeks", last: 26, unit: "week" },
];
export const MONTH = "4w";
export const QUARTER = "12w";

/** What the server is asked for. */
export function timeOf({ get }: Pick<Filters, "get">, standard: string) {
  const known = (value: string | undefined) => TIMES.find((time) => time.value === value);
  const { last, unit } = known(get("time")) ?? known(standard)!;
  return { last, unit, zone: ZONE };
}

export const nameOf = (start: string, unit: TimeUnit) =>
  unit === "week"
    ? `Week of ${formatDay(start, { year: "numeric" })}`
    : formatDay(start, { weekday: "short", year: "numeric" });

/** For a chart whose rows are the days or weeks of a report. */
export const calendar = (unit: TimeUnit) => ({
  name: ({ start }: { start: string }) => nameOf(start, unit),
  mark: ({ start }: { start: string }) => formatDay(start),
});

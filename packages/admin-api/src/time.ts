/** The time that a report is about: the last days or weeks of whoever looks at it. */

import type { Query } from "./database";

/** What the time is cut into. */
export const TIME_UNITS = ["day", "week"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

export interface Time {
  /** So many days or weeks, with the current one. */
  last: number;
  unit: TimeUnit;
  zone: string;
}

export interface Span {
  since: Date;
  /**
   * What it is compared with: as many days or weeks before. They end as far into their last one as
   * now is into the current one, or every morning would look like a slump.
   */
  before: { since: Date; until: Date };
  /** Each day, or the Monday of each week, as `2026-01-31`. The current one is the last. */
  starts: string[];
}

/** `now` is for tests. */
export async function spanOf(
  db: Query,
  { last, unit, zone }: Time,
  now = new Date(),
): Promise<Span> {
  const { rows } = await db.query<
    Record<"since" | "before" | "until", Date> & Pick<Span, "starts">
  >(
    // Days are counted where the viewer is, since not each of them has 24 hours.
    `SELECT (this-(last-1)*one) AT TIME ZONE $2 AS since,
       (this-(2*last-1)*one) AT TIME ZONE $2 AS before,(here-last*one) AT TIME ZONE $2 AS until,
       ARRAY(SELECT to_char(this-back*one,'YYYY-MM-DD') FROM generate_series(last-1,0,-1) AS back)
         AS starts
     FROM (SELECT $1::int AS last,interval '1 ${unit}' AS one,$3::timestamptz AT TIME ZONE $2 AS here,
       date_trunc('${unit}',$3::timestamptz AT TIME ZONE $2) AS this) t`,
    [last, zone, now],
  );
  const { since, before, until, starts } = rows[0]!;
  return { since, before: { since: before, until }, starts };
}

/** The day or week that a moment belongs to, as one of `starts`. */
export const periodOf = (moment: string, unit: TimeUnit, zone: string) =>
  `to_char(date_trunc('${unit}',${moment} AT TIME ZONE ${zone}),'YYYY-MM-DD')`;

/** In milliseconds. Null: there is nothing to measure. */
export interface Spread {
  /** Half took so long at most, and 19 of 20. */
  half: number | null;
  most: number | null;
}

/** Selects one as `<name>Half` and `<name>Most`. */
export const spread = (column: string, name: string, filter = "") =>
  `(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${column}) ${filter})::float8 AS "${name}Half",
   (percentile_cont(0.95) WITHIN GROUP (ORDER BY ${column}) ${filter})::float8 AS "${name}Most"`;

export type Spreads<Name extends string> = Record<`${Name}Half` | `${Name}Most`, number | null>;

export const spreadOf = <Name extends string>(
  row: Partial<Spreads<Name>> | undefined,
  name: Name,
): Spread => {
  const read = (key: keyof Spreads<Name>) => {
    const value = row?.[key] ?? null;
    return value === null ? null : Math.round(value);
  };
  return { half: read(`${name}Half`), most: read(`${name}Most`) };
};

/** How often each cause came up, in all and in each period, the most frequent first. */
export function trends<K extends string, T>(
  rows: { key: K; period: string; count: number; more: T }[],
  starts: string[],
): { key: K; count: number; periods: number[]; more: T[] }[] {
  const causes = new Map<K, { count: number; periods: number[]; more: T[] }>();
  for (const { key, period, count, more } of rows) {
    const cause = causes.get(key) ?? { count: 0, periods: starts.map(() => 0), more: [] };
    cause.count += count;
    const index = starts.indexOf(period);
    if (index >= 0) cause.periods[index]! += count;
    cause.more.push(more);
    causes.set(key, cause);
  }
  return [...causes]
    .map(([key, cause]) => ({ key, ...cause }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

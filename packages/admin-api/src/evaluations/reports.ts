/**
 * Reports that somebody saved. Each evaluator keeps its own in the same kind of table, which nothing
 * is ever taken out of. All numbers are in the report itself, so it stays when its evaluations go.
 */

import { z } from "zod";
import type { Area, Database, Query } from "../database";
import { NotFound, Refused, type Listed } from "../http";

/** Side by side, more than these could not be read any more. */
export const MOST_COMPARED = 4;
/**
 * How the content is laid out now. Whoever changes what a report is made of raises this, and keeps
 * those readable that were saved before. Nobody can save them again.
 */
const FORMAT = 2;
/** Each comes with all that it says. */
const LIST = 10;

const evaluations = z
  .array(z.uuid())
  .max(MOST_COMPARED, `A report can be on ${MOST_COMPARED} evaluations at most.`)
  .refine((ids) => new Set(ids).size === ids.length, "One of them is there twice.");
/** `a,b,c` in an address. */
export const CHOSEN = z.object({
  of: z.preprocess(
    (value) => (typeof value === "string" ? value.split(",").filter(Boolean) : []),
    evaluations,
  ),
});
export const NEW_REPORT = z.strictObject({
  evaluations: evaluations.min(1),
  /** Empty: it goes by what it says. */
  name: z.string().trim().max(120),
});
export type NewReport = z.output<typeof NEW_REPORT>;

/** A report, as far as it takes to tell it from others. */
export interface ReportRef {
  id: string;
  name: string;
  createdBy: string | null;
  createdAt: Date;
  /** The IDs of those that it is about. */
  evaluations: string[];
}
export interface SavedReport<T> extends ReportRef {
  content: T;
  /** Evaluations of it that were deleted since. */
  gone: string[];
}

const REPORT = `r.id,r.name,r.created_by AS "createdBy",r.created_at AS "createdAt",r.evaluations`;
const GONE = `ARRAY(SELECT about FROM unnest(r.evaluations) AS about
  WHERE NOT EXISTS (SELECT FROM evaluations e WHERE e.id=about)) AS gone`;

/** They came after the evaluations, so a service of an older version has not made their table. */
export async function hasReports(db: Query): Promise<boolean> {
  const { rows } = await db.query<{ there: boolean }>(
    "SELECT to_regclass('reports') IS NOT NULL AS there",
  );
  return rows[0]!.there;
}

/** The newest first. */
export const listReports = <T>(
  database: Database,
  area: Area,
  { skip }: { skip: number },
): Promise<Listed<SavedReport<T>>> =>
  database.read(area, async (db) => {
    if (!(await hasReports(db))) return { total: 0, rows: [] };
    const { rows } = await db.query<SavedReport<T>>(
      `SELECT ${REPORT},r.content,${GONE} FROM reports r ORDER BY r.created_at DESC,r.id
       LIMIT ${LIST} OFFSET $1`,
      [skip],
    );
    const all = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM reports");
    return { total: all.rows[0]!.total, rows };
  });

export const describeReport = <T>(
  database: Database,
  area: Area,
  id: string,
): Promise<SavedReport<T>> =>
  database.read(area, async (db) => {
    const { rows } = (await hasReports(db))
      ? await db.query<SavedReport<T>>(
          `SELECT ${REPORT},r.content,${GONE} FROM reports r WHERE r.id=$1`,
          [id],
        )
      : { rows: [] };
    if (!rows[0]) throw new NotFound("There is no such report.");
    return rows[0];
  });

/** Those about exactly these evaluations, in whatever order, the newest first. */
export async function reportsOn(db: Query, evaluations: string[]): Promise<ReportRef[]> {
  if (!evaluations.length || !(await hasReports(db))) return [];
  const { rows } = await db.query<ReportRef>(
    `SELECT ${REPORT} FROM reports r WHERE r.evaluations @> $1::uuid[] AND r.evaluations <@ $1::uuid[]
     ORDER BY r.created_at DESC,r.id`,
    [evaluations],
  );
  return rows;
}

/** The newest one about any of these evaluations. */
export async function reportWith(db: Query, evaluations: string[]): Promise<ReportRef | null> {
  if (!evaluations.length || !(await hasReports(db))) return null;
  const { rows } = await db.query<ReportRef>(
    `SELECT ${REPORT} FROM reports r WHERE r.evaluations && $1::uuid[]
     ORDER BY r.created_at DESC,r.id LIMIT 1`,
    [evaluations],
  );
  return rows[0] ?? null;
}

export async function saveReport(
  database: Database,
  area: Area,
  { name, evaluations }: NewReport,
  {
    by,
    content,
    running,
  }: {
    by: string | null;
    /** Null: nothing of these evaluations is there yet. */
    content: unknown;
    /** Any of them still goes on. */
    running: boolean;
  },
): Promise<{ id: string }> {
  // It could not be changed when the rest is there.
  if (running)
    throw new Refused(
      "One of these evaluations is still running. Save the report when it is over.",
    );
  if (!content) throw new Refused("There are no results yet that a report could show.");
  return database.change(area, async (db) => {
    if (!(await hasReports(db)))
      throw new Refused(
        "Reports cannot be saved here yet. The evaluator has to be updated first, which makes their table.",
      );
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO reports(name,evaluations,format,content,created_by) VALUES($1,$2,$3,$4,$5)
       RETURNING id`,
      [name, evaluations, FORMAT, JSON.stringify(content), by],
    );
    return rows[0]!;
  });
}

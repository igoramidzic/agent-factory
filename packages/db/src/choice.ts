/**
 * Which repositories a service works on, in one row next to its own tables. The service writes what
 * its settings name. The admin app writes what somebody picked there, which then counts instead.
 */

import { isDeepStrictEqual } from "node:util";
import { repositoryChoice, type RepositoryChoice } from "@af/core";
import pg from "pg";
import { transaction, type Db } from "./db";
import { GRANT_LOCK_KEY } from "./grants";

export interface StoredChoice {
  /** What the settings of the service name. Null: it has not started since it writes this down. */
  settings: RepositoryChoice | null;
  /** What was picked. Null: the settings count. */
  chosen: RepositoryChoice | null;
  /** Who picked it, or went back to the settings, and when. */
  by: string | null;
  at: Date | null;
}

export async function readChoice(db: Db): Promise<StoredChoice> {
  const { rows } = await db.query<Record<"settings" | "chosen", unknown> & StoredChoice>(
    `SELECT settings,chosen,chosen_by AS by,chosen_at AS at FROM choice`,
  );
  const [row] = rows;
  if (!row) return { settings: null, chosen: null, by: null, at: null };
  const read = (value: unknown) => (value === null ? null : repositoryChoice.parse(value));
  return { ...row, settings: read(row.settings), chosen: read(row.chosen) };
}

/** Writes down what the settings of the service name, and answers with what counts. */
export async function openChoice(db: Db, settings: RepositoryChoice): Promise<RepositoryChoice> {
  const stored = await readChoice(db);
  if (!isDeepStrictEqual(stored.settings, settings))
    await db.query("UPDATE choice SET settings=$1", [JSON.stringify(settings)]);
  return stored.chosen ?? settings;
}

/** Saves what somebody picked. `seen`: when the choice that they looked at was made. */
export async function saveChoice(
  db: Db,
  { chosen, by, seen }: { chosen: RepositoryChoice | null; by: string | null; seen: Date | null },
): Promise<boolean> {
  const { rowCount } = await db.query(
    // A time loses its microseconds on the way to a page and back.
    `UPDATE choice SET chosen=$1,chosen_by=$2,chosen_at=date_trunc('milliseconds',clock_timestamp())
     WHERE chosen_at IS NOT DISTINCT FROM $3::timestamptz`,
    [chosen && JSON.stringify(chosen), by, seen],
  );
  return !!rowCount;
}

/** Lets these database users save a choice, and change nothing else. */
export async function letChoose(pool: pg.Pool, users: string[]): Promise<void> {
  if (!users.length) return;
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [GRANT_LOCK_KEY]);
    const to = users.map((user) => pg.escapeIdentifier(user)).join(", ");
    await db.query(`GRANT UPDATE (chosen, chosen_by, chosen_at) ON choice TO ${to}`);
  });
}

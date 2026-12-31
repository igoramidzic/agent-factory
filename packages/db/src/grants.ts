import pg from "pg";
import { transaction } from "./db";

/** Arbitrary constant for grants among advisory locks: two at once would fail. */
export const GRANT_LOCK_KEY = 7_262_410_003;

/**
 * Lets these database users read the tables in the schema of this connection, and nothing more. The
 * service that owns the tables calls it after its migrations.
 */
export const letRead = (pool: pg.Pool, users: string[]): Promise<void> =>
  grant(pool, users, (schema, to) => [
    `GRANT USAGE ON SCHEMA ${schema} TO ${to}`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${to}`,
  ]);

/** Lets them also change what is in some of these tables. */
export const letWrite = (pool: pg.Pool, users: string[], tables: string[]): Promise<void> =>
  grant(pool, users, (schema, to) => {
    const named = tables.map((table) => `${schema}.${pg.escapeIdentifier(table)}`).join(", ");
    return [`GRANT INSERT, UPDATE, DELETE ON ${named} TO ${to}`];
  });

/** Lets them add to some of these tables, but never change what is there. */
export const letAdd = (pool: pg.Pool, users: string[], tables: string[]): Promise<void> =>
  grant(pool, users, (schema, to) => {
    const named = tables.map((table) => `${schema}.${pg.escapeIdentifier(table)}`).join(", ");
    return [`GRANT INSERT ON ${named} TO ${to}`];
  });

/** Runs statements that give rights in the schema of this connection, for these users in one go. */
export async function grant(
  pool: pg.Pool,
  users: string[],
  statements: (schema: string, to: string) => string[],
): Promise<void> {
  if (!users.length) return;
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [GRANT_LOCK_KEY]);
    const { rows } = await db.query<{ schema: string }>("SELECT current_schema() AS schema");
    const schema = pg.escapeIdentifier(rows[0]!.schema);
    const to = users.map((user) => pg.escapeIdentifier(user)).join(", ");
    for (const statement of statements(schema, to)) await db.query(statement);
  });
}

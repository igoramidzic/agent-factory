import pg from "pg";
import { transaction } from "./db";

/** Arbitrary constant for grants among advisory locks: two at once would fail. */
export const GRANT_LOCK_KEY = 7_262_410_003;

/**
 * Lets these database users read the tables in the schema of this connection, and nothing more. The
 * service that owns the tables calls it after its migrations.
 */
export async function letRead(pool: pg.Pool, users: string[]): Promise<void> {
  if (!users.length) return;
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [GRANT_LOCK_KEY]);
    const { rows } = await db.query<{ schema: string }>("SELECT current_schema() AS schema");
    const schema = pg.escapeIdentifier(rows[0]!.schema);
    const to = users.map((user) => pg.escapeIdentifier(user)).join(", ");
    await db.query(`GRANT USAGE ON SCHEMA ${schema} TO ${to}`);
    await db.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${to}`);
  });
}

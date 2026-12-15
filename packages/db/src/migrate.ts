import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export const defaultMigrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));

// Arbitrary constant identifying "the agent-factory migrator" among advisory locks.
const MIGRATION_LOCK_KEY = 7_262_410_001;

/**
 * Applies every `NNNN_name.sql` file not yet recorded in `schema_migrations`, in
 * filename order, one transaction per file. Pass `dir` when the source layout is
 * not available (bundled apps). Returns the versions applied by this call.
 */
export async function migrate(
  pool: pg.Pool,
  dir: string = defaultMigrationsDir,
): Promise<string[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    // Session-level lock: concurrent starters queue here and then see the work as done.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      // A connection told to work in a schema of its own (AF_DB_SCHEMA) that does
      // not exist yet has no current schema: make the one its search path names.
      const where = await client.query<{ current: string | null; path: string }>(
        "SELECT current_schema() AS current, current_setting('search_path') AS path",
      );
      const wanted = where.rows[0]?.path.split(",")[0]?.trim().replace(/^"|"$/g, "");
      if (where.rows[0]?.current === null && wanted && /^[a-z_][a-z0-9_]*$/.test(wanted)) {
        await client.query(`CREATE SCHEMA IF NOT EXISTS ${wanted}`);
      }
      await client.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           version text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      const done = new Set(
        (await client.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map(
          (row) => row.version,
        ),
      );
      for (const file of files) {
        const version = file.replace(/\.sql$/, "");
        if (done.has(version)) continue;
        const sql = await readFile(`${dir}/${file}`, "utf8");
        try {
          await client.query("BEGIN");
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw new Error(`migration ${version} failed: ${(error as Error).message}`, {
            cause: error,
          });
        }
        applied.push(version);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
  return applied;
}

export interface SchemaDifference {
  /** Migrations this code has and the database does not: this code is newer than the database. */
  missing: string[];
  /** Migrations the database has and this code does not: this code is older than the database. */
  unknown: string[];
}

/** The versions applied to the database, oldest first; none when it was never migrated. */
export async function appliedMigrations(pool: pg.Pool): Promise<string[]> {
  try {
    const { rows } = await pool.query<{ version: string }>(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    return rows.map((row) => row.version);
  } catch (error) {
    // undefined_table: nothing was ever migrated here.
    if ((error as { code?: unknown }).code !== "42P01") throw error;
    return [];
  }
}

/** Compares applied migrations with the ones this code comes with. */
export async function compareMigrations(
  applied: readonly string[],
  dir: string = defaultMigrationsDir,
): Promise<SchemaDifference> {
  const own = (await readdir(dir))
    .filter((name) => name.endsWith(".sql"))
    .map((name) => name.replace(/\.sql$/, ""))
    .sort();
  return {
    missing: own.filter((version) => !applied.includes(version)),
    unknown: applied.filter((version) => !own.includes(version)),
  };
}

/**
 * Compares the database's applied migrations with the ones this code comes with,
 * and changes nothing: for a program that uses the schema but does not own it.
 */
export async function compareSchema(
  pool: pg.Pool,
  dir: string = defaultMigrationsDir,
): Promise<SchemaDifference> {
  return compareMigrations(await appliedMigrations(pool), dir);
}

import type pg from "pg";

/** The pool, or the connection of a transaction that the caller holds. */
export type Db = Pick<pg.Pool, "query">;

/** Keeps everything `work` wrote, or nothing when it throws. */
export async function transaction<T>(
  pool: pg.Pool,
  work: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    db.release();
  }
}

/** For LIKE: rows that contain this. What someone types is text, not a pattern. */
export const containing = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** PostgreSQL's own code for what went wrong, such as 23505 for a duplicate. */
export function pgCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

import pg from "pg";

export function createPool(databaseUrl: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  // An idle client dying (server restart) must not crash the process; the pool replaces it.
  pool.on("error", () => undefined);
  return pool;
}

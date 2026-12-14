import { randomBytes } from "node:crypto";
import type pg from "pg";

/**
 * The key people's source-control tokens are encrypted under: AF_SECRET_KEY when
 * it is set. Without one the factory makes a key on first use and keeps it in
 * its own database, which is what a deployment with no secret store can do. The
 * tokens are then only as private as that database: set AF_SECRET_KEY where
 * anyone else can read it.
 */
export async function resolveSecretKey(
  pool: pg.Pool,
  configured: string | undefined,
): Promise<{ key: string; source: "configured" | "database" }> {
  if (configured) return { key: configured, source: "configured" };
  await pool.query(
    "INSERT INTO factory_settings (key, value) VALUES ('secret_key', $1) ON CONFLICT (key) DO NOTHING",
    [randomBytes(32).toString("base64url")],
  );
  const found = await pool.query<{ value: string }>(
    "SELECT value FROM factory_settings WHERE key = 'secret_key'",
  );
  const key = found.rows[0]?.value;
  if (!key) throw new Error("The factory's own secret key could not be stored.");
  return { key, source: "database" };
}

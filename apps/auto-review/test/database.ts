import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import { migrations } from "../src/database";
import { ReviewStore } from "../src/store";

/** A throwaway database with this service's tables, in the schema they have by default. */
export async function reviewDatabase() {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "auto_review" });
  const cleanup = async () => {
    await pool.end();
    await drop();
  };
  try {
    await migrate(pool, migrations);
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { databaseUrl, pool, store: new ReviewStore(pool), cleanup };
}

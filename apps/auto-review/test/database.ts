import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import { onTestFinished } from "vitest";
import { migrations } from "../src/database";
import { ReviewStore } from "../src/store";

/** A database for one test, with this service's tables in the schema they have by default. */
export async function reviewDatabase() {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl, { schema: "auto_review" });
  onTestFinished(async () => {
    await pool.end();
    await drop();
  });
  await migrate(pool, migrations);
  return { pool, store: new ReviewStore(pool) };
}

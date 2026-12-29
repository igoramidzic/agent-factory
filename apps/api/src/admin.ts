/**
 * Operator commands. These talk to the database directly, so they run where the
 * database credentials live, not through the public API.
 */

import { loadDotEnv, loadEnv } from "@af/core";
import { PgStore, createPool, poolOptions } from "@af/db";
import { runAdmin } from "./admin-commands";

loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL, poolOptions(env));
const store = new PgStore(pool);
try {
  process.exitCode = await runAdmin(process.argv.slice(2), {
    pool,
    store,
    env,
    print: (text) => console.log(text),
    printError: (text) => console.error(text),
  });
} finally {
  await store.close();
  await pool.end();
}

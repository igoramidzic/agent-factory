import { loadDotEnv, loadEnv } from "@af/core";
import { createPool, poolOptions } from "./pool";
import { migrate } from "./migrate";

// The same database, schema and sign-in as the API's, so that this migrates what it uses.
loadDotEnv();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL, poolOptions(env));
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}

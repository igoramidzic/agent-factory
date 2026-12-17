import { loadDotEnv, loadEnv } from "@af/core";
import { openDatabase } from "./cloud-sql";
import { migrate } from "./migrate";

// The same database, schema and sign-in as the API's, so that this migrates what it uses.
loadDotEnv();
const env = loadEnv();
const { pool, close } = await openDatabase(env, "operator");
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await close();
}

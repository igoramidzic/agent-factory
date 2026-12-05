import { createPool } from "./pool";
import { migrate } from "./migrate";

const url = process.env.DATABASE_URL || "postgres://af:af@localhost:5432/agent_factory";
const pool = createPool(url);
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}

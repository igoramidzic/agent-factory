/** The runner's own tables: how to reach them, and what has to be done before they are used. */

import { fileURLToPath } from "node:url";
import { createPool, migrate, poolOptions } from "@af/db/connection";
import type { Settings } from "./settings";

export const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
/** Its queries are short, and the server's limit counts for everything that uses the database. */
const CONNECTIONS = 4;

export function openDatabase(settings: Settings) {
  const pool = createPool(settings.DATABASE_URL, {
    ...poolOptions(settings),
    schema: settings.AF_CHAT_EVALUATOR_DB_SCHEMA,
    max: CONNECTIONS,
  });
  return { pool, prepare: () => migrate(pool, migrations) };
}

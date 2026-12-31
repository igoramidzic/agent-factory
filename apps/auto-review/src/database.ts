/** The service's own tables: how to reach them, and what has to be done before they are used. */

import { fileURLToPath } from "node:url";
import {
  createPool,
  letAdd,
  letChoose,
  letRead,
  letWrite,
  migrate,
  poolOptions,
} from "@af/db/connection";
import type { Settings } from "./settings";

export const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
/** Its queries are short, and the server's limit counts for everything that uses the database. */
const CONNECTIONS = 5;

export function openDatabase(settings: Settings) {
  const pool = createPool(settings.DATABASE_URL, {
    ...poolOptions(settings),
    schema: settings.AF_AUTO_REVIEW_DB_SCHEMA,
    max: CONNECTIONS,
  });
  /** Brings the tables up to date and says who may use them. Returns the migrations it applied. */
  async function prepare(): Promise<string[]> {
    const applied = await migrate(pool, migrations);
    const readers = settings.AF_AUTO_REVIEW_READERS;
    await letRead(pool, readers);
    await letChoose(pool, readers);
    if (settings.AF_AUTO_REVIEW_EVALUATIONS) {
      await letWrite(pool, readers, ["evaluations", "trials", "trial_findings", "targets"]);
      await letAdd(pool, readers, ["reports"]);
    }
    return applied;
  }
  return { pool, prepare };
}

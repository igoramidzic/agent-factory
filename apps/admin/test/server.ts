/** What the tests of the server share: databases with the tables of the services, and the app. */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrations as indexMigrations } from "@af/codebase-index";
import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import type { InjectOptions } from "fastify";
import type pg from "pg";
import { createApp } from "../src/server/app";
import { Job } from "../src/server/codebase-index/job";
import { Database, type Area } from "../src/server/database";
import { loadSettings } from "../src/server/settings";
import type { Json } from "../src/web/lib/api";

/**
 * Where each part has its tables, and what makes them. Services do not import each other, but these
 * queries have to understand the tables as auto review makes them, and not a copy.
 */
const TABLES: Record<Area, { schema?: string; folder?: string }> = {
  index: { schema: "codebase_index", folder: indexMigrations },
  reviews: {
    schema: "auto_review",
    folder: fileURLToPath(new URL("../../auto-review/migrations", import.meta.url)),
  },
  chats: {},
};

/** A throwaway database with the tables of these parts, and a connection to each as its service has. */
export async function databaseWith(...areas: Area[]) {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const open = (area: Area) => createPool(databaseUrl, { schema: TABLES[area].schema });
  const pools = { index: open("index"), reviews: open("reviews"), chats: open("chats") };
  for (const area of areas) await migrate(pools[area], TABLES[area].folder);
  const close = async () => {
    await Promise.all(Object.values(pools).map((pool) => pool.end()));
    await drop();
  };
  return { databaseUrl, pools, close };
}

/** Adds rows. Columns that the first of them does not name keep their defaults. */
export async function insert(pool: pg.Pool, table: string, rows: object[]) {
  const columns = Object.keys(rows[0]!).join(",");
  await pool.query(
    `INSERT INTO ${table} (${columns}) SELECT ${columns}
     FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
    [JSON.stringify(rows)],
  );
}

/** The app as `main.ts` puts it together. Its runs do nothing unless a test says what they do. */
export function adminOn(
  databaseUrl: string,
  {
    env = {},
    job: jobEnv = {},
    dev = false,
    script = "",
    cwd = mkdtempSync(join(tmpdir(), "af-admin-")),
  }: {
    env?: Record<string, string>;
    /** Whether the database is that of the dev environment. */
    dev?: boolean;
    /** The settings of the job. */
    job?: Record<string, string>;
    /** What a run executes in place of the job. */
    script?: string;
    /** Where a run starts, and where it looks for `.env`. */
    cwd?: string;
  } = {},
) {
  const settings = {
    ...loadSettings({ DATABASE_URL: databaseUrl, LOG_LEVEL: "silent", ...env }),
    onDev: dev,
  };
  const database = new Database(settings);
  const command = [process.execPath, "--input-type=module", "-e", script];
  const job = new Job(settings, { env: jobEnv, command, cwd });
  const app = createApp({ settings, database, job });
  const answerOf = async (request: InjectOptions) => {
    const response = await app.inject(request);
    return { status: response.statusCode, body: response.json<unknown>() };
  };
  return {
    ...{ app, database, job },
    /** What a page gets from an address that has to answer. */
    async get<T>(path: string): Promise<Json<T>> {
      const { status, body } = await answerOf({ url: "/api" + path });
      if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(body)}`);
      return body as Json<T>;
    },
    /** What it gets from one that may refuse, or from one that changes something. */
    ask: (path: string, body?: object) =>
      answerOf({ url: "/api" + path, ...(body && { method: "POST", payload: body }) }),
    async close() {
      await app.close();
      await job.stop();
      await database.close();
    },
  };
}
export type Admin = ReturnType<typeof adminOn>;

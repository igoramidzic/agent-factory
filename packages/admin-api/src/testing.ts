/** What tests share: databases with the tables of the services, and something to ask. */

import { fileURLToPath } from "node:url";
import { migrations as indexMigrations } from "@af/codebase-index";
import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import type pg from "pg";
import { adminApi, type AdminParts } from "./api";
import type { ChoiceParts } from "./choices";
import { Database, type Area } from "./database";
import { adminSettings } from "./settings";

/**
 * Where each part has its tables, and what makes them. Services do not import each other, but these
 * queries have to understand the tables as auto review makes them, and not a copy.
 */
const TABLES: Record<Area, { schema?: string; folder?: string }> = {
  index: { schema: "codebase_index", folder: indexMigrations },
  reviews: {
    schema: "auto_review",
    folder: fileURLToPath(new URL("../../../apps/auto-review/migrations", import.meta.url)),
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

/** What is left of an answer after its way through JSON. */
type Sent<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Sent<U>[]
    : T extends object
      ? { [K in keyof T]: Sent<T[K]> }
      : T;

/** Asks an app that has the addresses under /api. */
export function asking(app: FastifyInstance) {
  const answerOf = async (request: InjectOptions) => {
    const response = await app.inject(request);
    return { status: response.statusCode, body: response.json<unknown>() };
  };
  return {
    /** What a page gets from an address that has to answer. */
    async get<T>(path: string): Promise<Sent<T>> {
      const { status, body } = await answerOf({ url: "/api" + path });
      if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(body)}`);
      return body as Sent<T>;
    },
    /** What it gets from one that may refuse, or from one that changes something. */
    ask: (path: string, body?: object) =>
      answerOf({ url: "/api" + path, ...(body && { method: "POST", payload: body }) }),
  };
}

export type RunsOf = NonNullable<AdminParts["runs"]>;

/** Nobody can look around on a code host, unless a test says who. */
export const noChoices: ChoiceParts = { browsers: () => ({}), who: () => null };

/** The addresses by themselves, over a database. `runs`: what starts the job, if anything does. */
export function adminOn(databaseUrl: string, runs?: RunsOf, choices = noChoices) {
  const settings = adminSettings.parse({ DATABASE_URL: databaseUrl });
  const database = new Database(settings);
  const app = fastify();
  void app.register(
    async (api) =>
      adminApi(api, { settings, database, deployed: true, choices, ...(runs && { runs }) }),
    { prefix: "/api" },
  );
  return {
    ...{ app, database, ...asking(app) },
    async close() {
      await app.close();
      await database.close();
    },
  };
}
export type Admin = ReturnType<typeof adminOn>;

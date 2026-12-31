/** What tests share: databases with the tables of the services, and something to ask. */

import { fileURLToPath } from "node:url";
import { migrations as indexMigrations } from "@af/codebase-index";
import { createPool, migrate } from "@af/db/connection";
import { createEmptyDatabase } from "@af/db/testing";
import fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import type pg from "pg";
import { onTestFinished } from "vitest";
import { adminApi, type AdminParts } from "./api";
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
  evaluator: {
    schema: "chat_evaluator",
    folder: fileURLToPath(new URL("../../../apps/chat-evaluator/migrations", import.meta.url)),
  },
};

/** A throwaway database with the tables of these parts, and a connection to each as its service has. */
export async function databaseWith(...areas: Area[]) {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const open = (area: Area) => createPool(databaseUrl, { schema: TABLES[area].schema });
  const pools = {
    index: open("index"),
    reviews: open("reviews"),
    chats: open("chats"),
    evaluator: open("evaluator"),
  };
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

/** The addresses by themselves, over a database. They are those of a deployment unless told. */
export function adminOn(databaseUrl: string, parts: Partial<AdminParts> = {}) {
  const settings = adminSettings.parse({ DATABASE_URL: databaseUrl });
  const database = new Database(settings);
  const app = fastify();
  void app.register(
    async (api) =>
      adminApi(api, {
        settings,
        database,
        deployed: true,
        models: () => ({ available: ["test:small", "test:large"], author: "test:large" }),
        // Nobody can look around on a code host, unless a test says who.
        choices: { browsers: () => ({}) },
        ...parts,
      }),
    { prefix: "/api" },
  );
  return {
    app,
    database,
    ...asking(app),
    async close() {
      await app.close();
      await database.close();
    },
  };
}
export type Admin = ReturnType<typeof adminOn>;

/** The addresses over a throwaway database with the tables of these parts. */
export async function openAdmin(areas: Area[], parts?: Partial<AdminParts>) {
  const { databaseUrl, pools, close } = await databaseWith(...areas);
  const admin = adminOn(databaseUrl, parts);
  const closeAll = async () => {
    await admin.close();
    await close();
  };
  return { admin, pools, databaseUrl, close: closeAll };
}

/** The same for a single test, which closes it when it is done. */
export async function adminWith(areas: Area[], parts?: Partial<AdminParts>) {
  const opened = await openAdmin(areas, parts);
  onTestFinished(opened.close);
  return opened;
}

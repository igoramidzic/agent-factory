/**
 * The parts of the database that the pages show. Three things are written: which repositories are
 * chosen, and the evaluations of auto review and of the chats.
 */

import { createPool, poolOptions, transaction } from "@af/db/connection";
import type pg from "pg";
import type { AdminSettings } from "./settings";

export type Area = "index" | "reviews" | "chats" | "evaluator";

/**
 * Why there is nothing to show of an area. `missing`: its tables were never made. `forbidden`: this
 * account may not read them. `outdated`: they are of another version. `unreachable`: there is no
 * connection. `slow`: the answer took too long.
 */
export type AreaProblem = "missing" | "forbidden" | "outdated" | "unreachable" | "slow";

/** Runs the queries of one transaction. */
export type Query = pg.PoolClient;

export class AreaError extends Error {
  constructor(
    readonly area: Area,
    readonly problem: AreaProblem,
    /** What the database said, for whoever has to find out why. */
    readonly said: string,
    cause?: unknown,
  ) {
    super(`${area}: ${problem}: ${said}`, { cause });
  }
}

/** The most one query may take. Somebody is waiting for it. */
const QUERY_MS = 10_000;
/** For each area, as many as are needed. A slow question about one must not keep the others waiting. */
const CONNECTIONS = 4;
/** Longer than a server on another continent takes, and shorter than people wait. */
const CONNECT_MS = 5000;

const PROBLEMS: Record<string, AreaProblem> = {
  "42P01": "missing",
  "3F000": "missing",
  "42501": "forbidden",
  "42703": "outdated",
  "57014": "slow",
  // What the server and the network say before there is a connection.
  "28000": "unreachable",
  "28P01": "unreachable",
  "3D000": "unreachable",
  "53300": "unreachable",
  "57P01": "unreachable",
  "57P03": "unreachable",
  ECONNREFUSED: "unreachable",
  ECONNRESET: "unreachable",
  EHOSTUNREACH: "unreachable",
  ENOENT: "unreachable",
  ENOTFOUND: "unreachable",
  ETIMEDOUT: "unreachable",
};

/** What the driver says itself. */
const WITHOUT_CODE: [RegExp, AreaProblem][] = [
  // All connections of the area were busy.
  [/timeout exceeded when trying to connect/, "slow"],
  [/due to connection timeout/, "unreachable"],
];

export class Database {
  readonly pools: Record<Area, pg.Pool>;
  readonly schemas: Record<Area, string>;

  /** `connections`: the most that each area may hold, where others need the database as well. */
  constructor(settings: AdminSettings, connections = CONNECTIONS) {
    this.schemas = {
      index: settings.AF_CODEBASE_INDEX_DB_SCHEMA,
      reviews: settings.AF_AUTO_REVIEW_DB_SCHEMA,
      chats: settings.AF_DB_SCHEMA ?? "public",
      evaluator: settings.AF_CHAT_EVALUATOR_DB_SCHEMA,
    };
    const open = (schema: string | undefined) => {
      const pool = createPool(settings.DATABASE_URL, {
        ...poolOptions(settings),
        schema,
        max: connections,
        // The account may be one that writes. A query cannot, unless it comes through `change`.
        readOnly: true,
      });
      pool.options.connectionTimeoutMillis = CONNECT_MS;
      return pool;
    };
    this.pools = {
      index: open(settings.AF_CODEBASE_INDEX_DB_SCHEMA),
      reviews: open(settings.AF_AUTO_REVIEW_DB_SCHEMA),
      chats: open(settings.AF_DB_SCHEMA),
      evaluator: open(settings.AF_CHAT_EVALUATOR_DB_SCHEMA),
    };
  }

  /** Runs queries of one area that cannot change anything and that give up in time. */
  read<T>(area: Area, work: (db: Query) => Promise<T>): Promise<T> {
    return this.explained(area, () =>
      transaction(this.pools[area], async (db) => {
        await db.query(`SET TRANSACTION READ ONLY; SET LOCAL statement_timeout=${QUERY_MS}`);
        return work(db);
      }),
    );
  }

  /** Runs what is meant to change something: all of it, or nothing. */
  change<T>(area: Area, work: (db: Query) => Promise<T>): Promise<T> {
    return this.explained(area, () =>
      transaction(this.pools[area], async (db) => {
        await db.query(`SET TRANSACTION READ WRITE; SET LOCAL statement_timeout=${QUERY_MS}`);
        return work(db);
      }),
    );
  }

  /** Says what an error of the database means for the page. Other errors stay as they are. */
  async explained<T>(area: Area, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw (await this.explain(area, error)) ?? error;
    }
  }

  private async explain(area: Area, error: unknown): Promise<AreaError | undefined> {
    if (error instanceof AreaError) return error;
    const { code, message, errors } = error as {
      code?: string;
      message?: string;
      errors?: Error[];
    };
    // A name with several addresses fails once for each, and the whole of it says nothing.
    const said = message || errors?.map((one) => one.message).join(", ") || String(error);
    const problem = PROBLEMS[code ?? ""] ?? WITHOUT_CODE.find(([words]) => words.test(said))?.[1];
    if (!problem) return;
    if (problem === "missing" && (await this.isHidden(area)))
      // What it says to a query that names the schema.
      return new AreaError(
        area,
        "forbidden",
        `permission denied for schema ${this.schemas[area]}`,
        error,
      );
    return new AreaError(area, problem, said, error);
  }

  /** Without the right to use a schema, its tables look as if they did not exist. */
  private async isHidden(area: Area): Promise<boolean> {
    const { rows } = await this.pools[area].query<{ hidden: boolean }>(
      `SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname=$1
         AND NOT has_schema_privilege(oid,'USAGE')) AS hidden`,
      [this.schemas[area]],
    );
    return !!rows[0]?.hidden;
  }

  async close(): Promise<void> {
    await Promise.all(Object.values(this.pools).map((pool) => pool.end()));
  }
}

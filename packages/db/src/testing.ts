import { randomBytes } from "node:crypto";
import pg from "pg";
import { migrate } from "./migrate";
import { createPool } from "./pool";
import { PgStore } from "./store";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

export const hasTestDatabase = Boolean(testDatabaseUrl);

// Fail the suite rather than letting CI go green with every database test skipped.
if (process.env.REQUIRE_DB_TESTS && !hasTestDatabase) {
  throw new Error("REQUIRE_DB_TESTS is set but TEST_DATABASE_URL is not");
}

// Arbitrary constant identifying "creating a test database" among advisory locks.
const CREATE_LOCK_KEY = 7_262_410_002;

export interface TestDatabase {
  pool: pg.Pool;
  store: PgStore;
  databaseUrl: string;
  cleanup(): Promise<void>;
}

/** A throwaway, fully migrated database on the server named by TEST_DATABASE_URL. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set");
  const name = `af_test_${randomBytes(6).toString("hex")}`;

  const admin = new pg.Client({ connectionString: testDatabaseUrl });
  await admin.connect();
  try {
    // CREATE DATABASE copies template1 and fails if another session is doing the
    // same. Test files of several packages run at once, so take turns.
    await admin.query("SELECT pg_advisory_lock($1)", [CREATE_LOCK_KEY]);
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }

  const url = new URL(testDatabaseUrl);
  url.pathname = `/${name}`;
  const databaseUrl = url.toString();
  const pool = createPool(databaseUrl);
  try {
    await migrate(pool);
  } catch (error) {
    await pool.end();
    await dropDatabase(testDatabaseUrl, name);
    throw error;
  }
  const store = new PgStore(pool);

  return {
    pool,
    store,
    databaseUrl,
    async cleanup() {
      await store.close();
      await pool.end();
      await dropDatabase(testDatabaseUrl, name);
    },
  };
}

async function dropDatabase(adminUrl: string, name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

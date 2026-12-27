import { randomBytes } from "node:crypto";
import { TERMINAL_STATUSES, type TaskStatus } from "@af/core";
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
  /** Changes a task's row directly, as a finished turn or an older version left it. */
  setTask(taskId: string, fields: TaskFields): Promise<void>;
  /** Adds an event to a task's history directly, and says so to open streams. */
  addEvent(taskId: string, type: string, payload?: object): Promise<number>;
  cleanup(): Promise<void>;
}

interface TaskFields {
  /** Ends or releases the task as well: only a claim gives it a lease. */
  status?: Exclude<TaskStatus, "running">;
  options?: object;
  result?: object;
  state?: object;
}

/** A throwaway database without any tables, for a service that brings its own. */
export async function createEmptyDatabase(): Promise<{
  databaseUrl: string;
  drop: () => Promise<void>;
}> {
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
  return { databaseUrl: url.toString(), drop: () => dropDatabase(testDatabaseUrl, name) };
}

/** A throwaway, fully migrated database on the server named by TEST_DATABASE_URL. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const { databaseUrl, drop } = await createEmptyDatabase();
  const pool = createPool(databaseUrl);
  try {
    await migrate(pool);
  } catch (error) {
    await pool.end();
    await drop();
    throw error;
  }
  const store = new PgStore(pool);

  return {
    pool,
    store,
    databaseUrl,
    async setTask(taskId, { status, ...fields }) {
      const names = Object.keys(fields);
      const set = names.map((name, i) => `${name}=$${i + 2}`);
      if (status)
        set.push(
          `status='${status}'`,
          `finished_at=${TERMINAL_STATUSES.includes(status) ? "now()" : "NULL"}`,
          "cancel_requested=false, locked_by=NULL, lease_expires_at=NULL",
        );
      const values = Object.values(fields).map((value) => JSON.stringify(value));
      const { rowCount } = await pool.query(
        `UPDATE tasks SET ${set.join(", ")}, updated_at=now() WHERE id=$1`,
        [taskId, ...values],
      );
      if (!rowCount) throw new Error("no task " + taskId);
    },
    async addEvent(taskId, type, payload = {}) {
      const { rows } = await pool.query<{ seq: string }>(
        `WITH e AS (INSERT INTO task_events (task_id, type, payload) VALUES ($1, $2, $3) RETURNING *)
         SELECT seq, pg_notify('af_events', json_build_object('taskId', task_id, 'seq', seq)::text) FROM e`,
        [taskId, type, JSON.stringify(payload)],
      );
      return Number(rows[0]!.seq);
    },
    async cleanup() {
      await store.close();
      await pool.end();
      await drop();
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

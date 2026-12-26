import { expect, it, onTestFinished, vi } from "vitest";
import { createPool, PgStore } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedTask, seedUser, waitFor } from "./helpers";

it.skipIf(!hasTestDatabase)(
  "listens again after an outage, and has everyone look for what they missed",
  async () => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store, pool } = db;
    const heard: string[] = [];
    const notices: unknown[] = [];
    let wakes = 0;
    await store.onEvent(({ taskId }) => heard.push(taskId));
    await store.onTaskChange((notice) => notices.push(notice));
    await store.onTaskQueued(() => wakes++);

    await pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND query LIKE 'LISTEN %'`,
    );
    // The database is not back yet when it is tried first.
    vi.spyOn(pool, "connect").mockRejectedValueOnce(new Error("the database is starting up"));
    await waitFor(() => wakes > 0);
    expect(notices).toEqual([null]);
    expect(heard).toEqual([]);

    const task = await seedTask(db, (await seedUser(db, "outage@example.com")).id);
    await waitFor(() => heard.includes(task.id) && wakes > 1 && notices.length > 1);
  },
);

it("says so when it cannot listen, and after it was closed", async () => {
  const pool = createPool("postgres://af@127.0.0.1:1/none");
  onTestFinished(() => pool.end());
  const store = new PgStore(pool);
  await expect(store.onTaskQueued(() => undefined)).rejects.toThrow(/ECONNREFUSED/);
  await store.close();
  await expect(store.onTaskQueued(() => undefined)).rejects.toThrow("store is closed");
});

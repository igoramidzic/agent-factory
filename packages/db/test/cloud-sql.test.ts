import { Socket } from "node:net";
import { loadEnv } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { migrate, openDatabase } from "../src";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedTask, seedUser } from "./helpers";

const config = {
  AF_CLOUD_SQL_INSTANCE: "bank:us-central1:pg",
  AF_DB_USER: "factory@bank.iam",
  AF_DB_SCHEMA: "boxes_test",
};

describe("Cloud SQL", () => {
  it("chooses automatic IAM on private IP and closes the connector with the pool", async () => {
    const connector = {
      getOptions: vi.fn(async () => ({ stream: () => new Socket() })),
      close: vi.fn(),
    };
    const env = loadEnv(config);
    expect(env).toMatchObject({
      AF_AUTO_MIGRATE: false,
      AF_WORKER_MODE: "dispatch",
      AF_RUNNER_API: true,
    });
    const { pool, close } = await openDatabase(env, "operator", () => connector);
    expect(connector.getOptions).toHaveBeenCalledWith({
      instanceConnectionName: config.AF_CLOUD_SQL_INSTANCE,
      ipType: "PRIVATE",
      authType: "IAM",
    });
    expect(pool.options).toMatchObject({
      user: "factory@bank.iam",
      database: "codi_boxes",
      options: "-c search_path=boxes_test",
      max: 2,
    });
    expect(pool.options.connectionString).toBeUndefined();
    await close();
    expect(connector.close).toHaveBeenCalledOnce();
  });

  it("fails closed on unsafe settings and connection errors", async () => {
    for (const override of [
      { AF_DB_AUTH: "password" },
      { AF_DB_EMBEDDED: "true" },
      { DATABASE_URL: "postgres://wrong" },
      { AF_AUTO_MIGRATE: "true" },
      { AF_DB_SCHEMA: "" },
      { AF_DB_SCHEMA: "public" },
      { AF_DB_SCHEMA: "pg_catalog" },
      { AF_DB_SCHEMA: "one,two" },
      { AF_DB_HOST: "localhost" },
      { AF_WORKER_MODE: "run" },
      { AF_RUNNER_API: "false" },
      { AF_RUNNER_TOKEN: "x".repeat(32) },
      { AF_TASKS_VISIBLE_TO: "everyone" },
    ])
      expect(() => loadEnv({ ...config, ...override })).toThrow();
    await expect(
      openDatabase(
        loadEnv({
          ...config,
          AF_RUNNER_CLOUD_RUN_JOB: "projects/p/locations/r/jobs/job",
          AF_RUNNER_SERVICE_ACCOUNT: "factory@bank.iam.gserviceaccount.com",
        }),
        "service",
      ),
    ).rejects.toThrow("separate");
    const close = vi.fn();
    await expect(
      openDatabase(loadEnv(config), "operator", () => ({
        getOptions: async () => {
          throw new Error("no IAM");
        },
        close,
      })),
    ).rejects.toThrow("no IAM");
    expect(close).toHaveBeenCalledOnce();
  });

  it.skipIf(!hasTestDatabase)(
    "upgrades from 0013 with queued work and invalidates expired dispatches",
    async () => {
      const db = await createTestDatabase();
      try {
        await db.pool.query(`DROP FUNCTION reset_runner_assignment() CASCADE;
        DROP TABLE runner_event_requests, runner_assignments;
        DELETE FROM schema_migrations WHERE version = '0014_runner_assignments'`);
        const task = await seedTask(db, (await seedUser(db, "upgrade@example.com")).id);
        expect(await migrate(db.pool)).toEqual(["0014_runner_assignments"]);
        expect(await db.store.getTask(task.id)).toEqual(task);
        expect(await db.store.reserveRunner(task.id, "old", 0)).toBe(true);
        await db.store.bindRunner("old", "stale");
        expect(await db.store.claimAssignedTask("old", "session", "request-id", 1000)).toBeNull();
        const attempts = await Promise.all(
          ["one", "two"].map((hash) => db.store.reserveRunner(task.id, hash, 30_000)),
        );
        expect(attempts.filter(Boolean)).toHaveLength(1);
      } finally {
        await db.cleanup();
      }
    },
  );
});

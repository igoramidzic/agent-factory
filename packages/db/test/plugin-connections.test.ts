import { expect, it } from "vitest";
import { migrate, PgPluginConnections } from "../src/index";
import { createTestDatabase, hasTestDatabase } from "../src/testing";
import { seedUser } from "./helpers";

it.skipIf(!hasTestDatabase)(
  "adds empty plugin storage to existing accounts and invalidates superseded flows",
  async ({ onTestFinished }) => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const user = await seedUser(db, "user@example.test");
    await db.pool.query(
      "DROP TABLE plugin_connections; DELETE FROM schema_migrations WHERE version='0038_plugin_connections'",
    );
    expect(await migrate(db.pool)).toEqual(["0038_plugin_connections"]);
    const jira = new PgPluginConnections(db.pool, "jira");
    const other = new PgPluginConnections(db.pool, "other");
    expect(await jira.read(user.id)).toBeNull();
    await jira.begin(user.id, "start");
    expect(await other.claim("start", "bad")).toBeUndefined();
    expect(await jira.claim("start", "first")).toBe(user.id);
    await jira.begin(user.id, "restart");
    expect(await jira.finish(user.id, "first", "stale")).toBe(false);
    expect(await jira.claim("restart", "second")).toBe(user.id);
    expect(await jira.finish(user.id, "second", "fresh")).toBe(true);
    expect(await jira.read(user.id)).toBe("fresh");
    expect(await other.read(user.id)).toBeNull();
    await jira.begin(user.id, "expires");
    await db.pool.query("UPDATE plugin_connections SET state_expires_at=now()-interval '1 minute'");
    expect(await jira.claim("expires", "late")).toBeUndefined();
    expect(await jira.read(user.id)).toBe("fresh");
    await jira.begin(user.id, "third");
    expect(await jira.claim("third", "pending")).toBe(user.id);
    await jira.disconnect(user.id);
    expect(await jira.finish(user.id, "pending", "stale")).toBe(false);
    expect(await jira.read(user.id)).toBeNull();
  },
);

import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { IndexStore } from "@af/codebase-index";
import { content, fill } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { databaseOf } from "../src/api";
import { AreaError, Database, type Area } from "../src/database";
import type { Overview } from "../src/overview";
import { adminSettings } from "../src/settings";
import { adminOn, databaseWith } from "../src/testing";

const NOWHERE = "postgres://af:secret@localhost:1/none";

async function setup(...areas: Area[]) {
  const { databaseUrl, pools, close } = await databaseWith(...areas);
  const admin = adminOn(databaseUrl);
  onTestFinished(async () => {
    await admin.close();
    await close();
  });
  return { admin, pools };
}

/** One address of each part. */
const ADDRESSES = { index: "/index/names", reviews: "/reviews/queue", chats: "/chats/active" };

describe.skipIf(!hasTestDatabase)("a part that cannot be read", () => {
  it("says that its tables were never made", async () => {
    const { admin } = await setup();
    for (const [area, address] of Object.entries(ADDRESSES))
      expect(await admin.ask(address)).toMatchObject({
        status: 503,
        body: { area, problem: "missing" },
      });
    // An index without tables is one that nobody has made yet, which is no mistake.
    expect(await admin.get("/index")).toBeNull();
    const { index, reviews, chats } = await admin.get<Overview>("/overview");
    expect([index.problem, reviews.problem, chats.problem]).toEqual([
      "missing",
      "missing",
      "missing",
    ]);
  });

  it("says that this account may not read them", async () => {
    const { admin } = await setup("index", "reviews", "chats");
    // An account that has a right to nothing of ours. To it a schema looks as if it did not exist.
    for (const pool of Object.values(admin.database.pools))
      pool.on("connect", (client) => void client.query("SET ROLE pg_monitor"));
    for (const [area, address] of Object.entries(ADDRESSES))
      expect(await admin.ask(address)).toMatchObject({
        status: 503,
        body: { area, problem: "forbidden" },
      });
    expect((await admin.ask(ADDRESSES.index)).body).toMatchObject({
      message: "permission denied for schema codebase_index",
    });
  });

  it("says that they are of another version", async () => {
    const { admin, pools } = await setup("index", "reviews");
    await pools.index.query("ALTER TABLE repositories DROP COLUMN failure");
    expect(await admin.ask("/index")).toMatchObject({
      status: 503,
      body: { problem: "outdated", message: expect.stringContaining("failure") as string },
    });
    // The others go on.
    expect((await admin.ask(ADDRESSES.reviews)).status).toBe(200);
  });
});

describe("a database that does not answer", () => {
  it("is named, with what the network said and without its password", async () => {
    const admin = adminOn(NOWHERE);
    onTestFinished(() => admin.close());
    for (const [area, address] of Object.entries(ADDRESSES)) {
      const { status, body } = await admin.ask(address);
      expect(status).toBe(503);
      expect(body).toMatchObject({ area, problem: "unreachable" });
      expect((body as { message: string }).message).toMatch(/ECONNREFUSED .*:1\b/);
      expect(JSON.stringify(body)).not.toContain("secret");
    }
  });

  it("is named as well when it takes the call and then says nothing", async () => {
    const silent = createServer().listen(0, "127.0.0.1");
    await once(silent, "listening");
    const { port } = silent.address() as AddressInfo;
    const admin = adminOn(`postgres://af:secret@127.0.0.1:${port}/none`);
    onTestFinished(async () => {
      await admin.close();
      silent.close();
    });
    for (const pool of Object.values(admin.database.pools))
      pool.options.connectionTimeoutMillis = 100;
    expect(await admin.ask(ADDRESSES.chats)).toMatchObject({
      status: 503,
      body: { area: "chats", problem: "unreachable" },
    });
    expect((await admin.get<Overview>("/overview")).index.problem).toBe("unreachable");
  });

  it.skipIf(!hasTestDatabase)("is slow, and not gone, while others keep it busy", async () => {
    const { databaseUrl, close } = await databaseWith("chats");
    const database = new Database(adminSettings.parse({ DATABASE_URL: databaseUrl }), 1);
    onTestFinished(async () => {
      await database.close();
      await close();
    });
    database.pools.chats.options.connectionTimeoutMillis = 100;
    const busy = database.read("chats", (db) => db.query("SELECT pg_sleep(0.5)"));
    const next = database.read("chats", (db) => db.query("SELECT 1"));
    await expect(next).rejects.toMatchObject({ area: "chats", problem: "slow" });
    await busy;
  });

  it("says why, whatever went wrong", async () => {
    const admin = adminOn(NOWHERE);
    onTestFinished(() => admin.close());
    const problemOf = (error: object) =>
      admin.database
        .explained("chats", () => Promise.reject(error as Error))
        .then(
          () => undefined,
          (found: unknown) => (found instanceof AreaError ? found.problem : found),
        );
    expect(await problemOf({ code: "57014", message: "canceling statement" })).toBe("slow");
    expect(await problemOf({ code: "28P01", message: "password" })).toBe("unreachable");
    // A mistake of this app is none of the database.
    const mistake = new TypeError("x is not a function");
    expect(await problemOf(mistake)).toBe(mistake);
    // It is written to the log, and not to the page.
    vi.spyOn(admin.database, "read").mockRejectedValueOnce(mistake);
    expect(await admin.ask(ADDRESSES.chats)).toEqual({
      status: 500,
      body: { message: "Something went wrong here. The log says what." },
    });
  });

  it("is told apart from others by its name", () => {
    const of = (env: Record<string, string>) => databaseOf(adminSettings.parse(env));
    expect(
      of({ DATABASE_URL: "postgres://af:af@db.example.test:5432/my%20factory?ssl=1" }),
    ).toEqual({ name: "my factory", host: "db.example.test" });
    expect(of({ DATABASE_URL: "/var/run/postgresql" })).toEqual({ name: "PostgreSQL", host: "" });
    expect(
      of({ AF_DB_AUTH: "gcp-iam", AF_DB_NAME: "factory", AF_DB_HOST: "/cloudsql/x:y:z" }),
    ).toEqual({ name: "factory", host: "/cloudsql/x:y:z" });
  });
});

describe.skipIf(!hasTestDatabase)("the overview", () => {
  it("has all three parts", async () => {
    const { admin, pools } = await setup("index", "reviews", "chats");
    await fill(new IndexStore(pools.index), { "acme/a": content({ "a.ts": {} }) });
    await pools.index.query("INSERT INTO runs DEFAULT VALUES");
    await pools.reviews.query(
      `INSERT INTO scopes (provider,name,problem) VALUES ('gitlab','acme',NULL),('gitlab','old','no_access')`,
    );
    const { index, reviews, chats } = await admin.get<Overview>("/overview");
    expect(index.data).toMatchObject({
      repositories: 1,
      files: 1,
      running: { outcome: "running" },
    });
    expect(reviews.data).toMatchObject({
      watched: 2,
      blocked: [{ provider: "gitlab", name: "old", problem: "no_access" }],
    });
    expect(chats.data).toMatchObject({ working: 0, day: { ended: 0, people: 0 } });
  });
});

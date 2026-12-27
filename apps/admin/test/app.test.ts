import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IndexStore } from "@af/codebase-index";
import { content, fill } from "@af/codebase-index/testing";
import { hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { databaseOf } from "../src/server/app";
import { AreaError, type Area } from "../src/server/database";
import type { Overview } from "../src/server/overview";
import { serveBuiltPages, serveSource } from "../src/server/pages";
import { loadSettings, onDev } from "../src/server/settings";
import { adminOn, databaseWith } from "./server";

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
        ...{ status: 503, body: { area, problem: "missing" } },
      });
    // An index without tables is one that nobody has made yet, which is no mistake.
    expect(await admin.get("/index")).toBeNull();
    const { index, reviews, chats } = await admin.get<Overview>("/overview");
    expect([index.problem, reviews.problem, chats.problem]).toEqual([
      ...["missing", "missing", "missing"],
    ]);
  });

  it("says that this account may not read them", async () => {
    const { admin } = await setup("index", "reviews", "chats");
    // An account that has a right to nothing of ours. To it a schema looks as if it did not exist.
    for (const pool of Object.values(admin.database.pools))
      pool.on("connect", (client) => void client.query("SET ROLE pg_monitor"));
    for (const [area, address] of Object.entries(ADDRESSES))
      expect(await admin.ask(address)).toMatchObject({
        ...{ status: 503, body: { area, problem: "forbidden" } },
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
    const timeout = new Error("timeout exceeded when trying to connect");
    expect(await problemOf(timeout)).toBe("unreachable");
    // A mistake of this app is none of the database.
    const mistake = new TypeError("x is not a function");
    expect(await problemOf(mistake)).toBe(mistake);
    // It is written to the log, and not to the page.
    admin.app.get("/api/mistake", () => Promise.reject(mistake));
    expect(await admin.ask("/mistake")).toEqual({
      status: 500,
      body: { message: "Something went wrong here. The log of the admin app says what." },
    });
  });

  it("is told apart from others by its name", () => {
    const of = (env: Record<string, string>) => databaseOf(loadSettings(env));
    expect(
      of({ DATABASE_URL: "postgres://af:af@db.example.test:5432/my%20factory?ssl=1" }),
    ).toEqual({ name: "my factory", host: "db.example.test" });
    expect(of({ DATABASE_URL: "/var/run/postgresql" })).toEqual({ name: "PostgreSQL", host: "" });
    expect(
      of({ AF_DB_AUTH: "gcp-iam", AF_DB_NAME: "factory", AF_DB_HOST: "/cloudsql/x:y:z" }),
    ).toEqual({ name: "factory", host: "/cloudsql/x:y:z" });
  });
});

describe("the settings", () => {
  it("open the app to this machine alone, unless they say otherwise", () => {
    expect(loadSettings({ AF_ADMIN_PORT: "", AF_ADMIN_URL: "" })).toMatchObject({
      ...{ AF_ADMIN_HOST: "127.0.0.1", AF_ADMIN_PORT: 8100 },
      ...{ AF_AUTO_REVIEW_DB_SCHEMA: "auto_review", AF_CODEBASE_INDEX_DB_SCHEMA: "codebase_index" },
    });
    expect(() => loadSettings({ AF_ADMIN_URL: "admin.example.test" })).toThrow("AF_ADMIN_URL");
    expect(() => loadSettings({ AF_ADMIN_PORT: "http" })).toThrow("AF_ADMIN_PORT");
  });

  it("lead to the dev environment without anything of this machine's own database", () => {
    const own = {
      ...{ DATABASE_URL: "postgres://af:af@localhost/mine", AF_DB_SCHEMA: "mine" },
      ...{
        AF_DB_AUTH: "gcp-iam",
        AF_DB_HOST: "/cloudsql/x:y:z",
        AF_DB_USER: "me",
        AF_DB_NAME: "b",
      },
    };
    expect(onDev(loadSettings({ ...own, AF_ADMIN_DEV_DATABASE_URL: "" }))).toBeUndefined();
    const url = "postgres://sam%40example.test@127.0.0.1:5433/factory";
    const dev = onDev(loadSettings({ ...own, AF_ADMIN_DEV_DATABASE_URL: url }))!;
    expect(dev).toMatchObject({ DATABASE_URL: url, AF_DB_AUTH: "password", onDev: true });
    expect([dev.AF_DB_HOST, dev.AF_DB_USER, dev.AF_DB_NAME, dev.AF_DB_SCHEMA]).toEqual(
      Array(4).fill(undefined),
    );
    const there = { AF_ADMIN_DEV_DATABASE_URL: url, AF_ADMIN_DEV_DB_SCHEMA: "factory" };
    expect(onDev(loadSettings({ ...own, ...there }))!.AF_DB_SCHEMA).toBe("factory");
  });
});

describe("the pages", () => {
  function built(files: Record<string, string>) {
    const folder = mkdtempSync(join(tmpdir(), "af-admin-"));
    mkdirSync(join(folder, "assets"));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
    const admin = adminOn(NOWHERE);
    onTestFinished(() => admin.close());
    serveBuiltPages(admin.app, folder);
    return (url: string, headers = {}) => admin.app.inject({ url, headers });
  }

  it("are handed out as they were built", async () => {
    const open = built({
      "index.html": "<html>",
      "assets/app-1.js": "run()",
      "favicon.svg": "<svg>",
    });
    // Each address of a page is that of the app, which finds out what to show.
    for (const url of ["/", "/index/runs?x=1", "/reviews/request/abc"]) {
      const { statusCode, body, headers } = await open(url);
      expect([statusCode, body, headers["cache-control"]]).toEqual([200, "<html>", "no-cache"]);
      expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
    const script = await open("/assets/app-1.js");
    expect(script.headers).toMatchObject({
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": expect.stringContaining("immutable") as string,
    });
    expect((await open("/favicon.svg")).headers["content-type"]).toBe("image/svg+xml");
    // A page that is still open can ask for a file of an older version.
    expect((await open("/assets/app-0.js")).statusCode).toBe(404);
    expect((await open("/", { host: "evil.test" })).statusCode).toBe(403);
  });

  it("say how to build them, if nobody did", async () => {
    const { statusCode, body } = await built({})("/");
    expect([statusCode, body]).toEqual([404, "The pages are not built. Run pnpm admin:web."]);
  });

  it("come from their source while they are developed, and let the app end", async () => {
    const admin = adminOn(NOWHERE);
    const { app } = admin;
    await serveSource(app);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const page = await (await fetch(`http://${address}/index/runs`)).text();
    expect(page).toContain("/@vite/client");
    // An open page keeps a connection, to hear of changes.
    const client = await (await fetch(`http://${address}/@vite/client`)).text();
    const token = /wsToken = "([^"]+)"/.exec(client)![1]!;
    const socket = new WebSocket(`ws://${address}/?token=${token}`, "vite-hmr");
    await new Promise((resolve) => socket.addEventListener("open", resolve));
    const gone = new Promise((resolve) => socket.addEventListener("close", resolve));
    await admin.close();
    await gone;
  }, 20_000);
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
      ...{ watched: 2, blocked: [{ provider: "gitlab", name: "old", problem: "no_access" }] },
    });
    expect(chats.data).toMatchObject({ working: 0, day: { ended: 0, people: 0 } });
  });
});

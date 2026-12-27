import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "@af/core";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAdminApp } from "../src/admin-app";
import { buildApp, type AppOptions } from "../src/app";
import { createAuthProvider, generateToken, hashToken } from "../src/auth";
import { createWebApp } from "../src/web";

const NOWHERE = "postgres://af:secret@localhost:1/none";

/** A checkout with the pages of both apps built. */
function checkout() {
  const root = mkdtempSync(join(tmpdir(), "af-admin-app-"));
  for (const app of ["web", "admin"]) {
    const dist = join(root, "apps", app, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), `<base href="/" /><title>${app}</title>`);
    writeFileSync(join(dist, "assets", "index-1.js"), `run("${app}")`);
  }
  return root;
}

const quiet = async () => async () => {};
/** The service as `main.ts` puts it together. Nobody is signed in unless a test says who may be. */
async function service(settings: Record<string, string> = {}, options: Partial<AppOptions> = {}) {
  const root = checkout();
  const source = {
    ...{ DATABASE_URL: NOWHERE, AF_ADMIN_ENABLED: "true", AF_WEB_BASE_PATH: "/boxes" },
    ...settings,
  };
  const env = loadEnv(source);
  const admin = createAdminApp(env, root, source);
  const app = await buildApp({
    store: { onEvent: quiet, onTaskChange: quiet } as unknown as AppOptions["store"],
    auth: { id: "token", authenticate: async () => null },
    web: createWebApp(join(root, "apps/web/dist"), env.AF_WEB_BASE_PATH),
    ...(admin && { admin }),
    ...options,
  });
  onTestFinished(async () => {
    await app.close();
    await admin?.close();
  });
  return (url: string, headers: Record<string, string> = {}) => app.inject({ url, headers });
}

describe("the pages of the admin app in the service", () => {
  it("are under a path of their own, beside those of the chats", async () => {
    const open = await service();
    // Each address is that of the app, which finds out what to show.
    for (const url of ["/admin", "/admin/", "/admin/index/runs?x=1", "/admin/reviews/request/a"]) {
      const { statusCode, headers, body } = await open(url);
      expect([statusCode, body]).toEqual([
        200,
        '<base href="/boxes/admin/" /><title>admin</title>',
      ]);
      expect(headers).toMatchObject({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "content-security-policy": expect.stringContaining("frame-ancestors 'none'") as string,
        "x-content-type-options": "nosniff",
      });
    }
    for (const url of ["/", "/c/1", "/administration"])
      expect((await open(url)).body).toBe('<base href="/boxes/" /><title>web</title>');
    expect((await open("/health")).json()).toEqual({ ok: true });
  });

  it("have files of their own, which never change", async () => {
    const open = await service();
    const script = await open("/admin/assets/index-1.js");
    expect([script.body, script.headers["cache-control"]]).toEqual([
      'run("admin")',
      expect.stringContaining("immutable"),
    ]);
    expect((await open("/assets/index-1.js")).body).toBe('run("web")');
    for (const url of ["/admin/assets/index-0.js", "/admin/..%2f..%2fweb%2fdist%2findex.html"])
      expect((await open(url)).statusCode).toBe(404);
  });

  it("are not there unless the deployment turns them on", async () => {
    const open = await service({ AF_ADMIN_ENABLED: "" });
    expect((await open("/admin")).body).toContain("<title>web</title>");
    expect((await open("/admin/api/app")).body).not.toContain("database");
  });
});

describe("what the pages ask the service", () => {
  it("is answered to nobody who is not signed in", async () => {
    const open = await service();
    for (const url of ["/admin/api/app", "/admin/api/overview", "/admin/api/nothing"]) {
      const { statusCode, headers, json } = await open(url, { authorization: "Bearer af_forged" });
      expect([url, statusCode, json()]).toEqual([url, 401, { message: "Sign in first." }]);
      expect(headers["cache-control"]).toBe("private, no-store");
    }
  });

  it("does not depend on the database to come up, and says what is wrong with it", async () => {
    const auth = { id: "token", authenticate: async () => ({ user: {} }) };
    const open = await service({}, { auth: auth as unknown as AppOptions["auth"] });
    expect((await open("/health")).statusCode).toBe(200);
    const { statusCode, body } = await open("/admin/api/chats/active");
    expect([statusCode, JSON.parse(body)]).toMatchObject([
      503,
      { area: "chats", problem: "unreachable" },
    ]);
    expect(body).not.toContain("secret");
  });

  it.skipIf(!hasTestDatabase)("is the same for everyone who is signed in", async () => {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const ada = { email: "ada@example.com", name: "Ada", admin: false, scm: {} };
    await syncCatalog(
      db.pool,
      { version: 1, defaults: { scmProvider: "gitlab" }, users: [ada], tlas: [] },
      { scmProvider: "gitlab" },
    );
    const { id: userId } = (await db.store.findUserByEmail(ada.email))!;
    const token = generateToken();
    await db.store.createApiToken({ userId, name: "test", tokenHash: hashToken(token) });
    const open = await service(
      { DATABASE_URL: db.databaseUrl, AF_AUTO_REVIEW_DB_SCHEMA: "reviews_here" },
      { store: db.store, auth: createAuthProvider("token", db.store) },
    );
    const ask = (path: string) => open("/admin/api" + path, { authorization: `Bearer ${token}` });

    const app = await ask("/app");
    expect(app.json()).toMatchObject({
      ...{ deployed: true, schemas: { index: "codebase_index", reviews: "reviews_here" } },
    });
    expect(app.headers["cache-control"]).toBe("private, no-store");
    expect((await ask("/overview")).json()).toMatchObject({
      ...{ index: { problem: "missing" }, reviews: { problem: "missing" } },
      chats: { data: { working: 0 }, problem: null },
    });
    // Runs of the index belong to its own job.
    for (const path of ["/index/job", "/index/job/plan", "/nothing"])
      expect([path, (await ask(path)).statusCode]).toEqual([path, 404]);
  });
});

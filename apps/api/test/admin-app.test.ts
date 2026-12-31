import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartJob } from "@af/admin-api";
import { databaseWith } from "@af/admin-api/testing";
import { loadEnv } from "@af/core";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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
async function service(
  settings: Record<string, string> = {},
  options: Partial<AppOptions> = {},
  startJob?: StartJob,
  gitlabToken?: (userId: string) => Promise<string | null>,
) {
  const root = checkout();
  const source = {
    DATABASE_URL: NOWHERE,
    AF_ADMIN_ENABLED: "true",
    AF_WEB_BASE_PATH: "/boxes",
    ...settings,
  };
  const env = loadEnv(source);
  const admin = createAdminApp(env, root, { source, startJob, gitlabToken });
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
  return (url: string, headers: Record<string, string> = {}, body?: object) =>
    app.inject({ url, headers, ...(body && { method: "POST", payload: body }) });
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
      {
        DATABASE_URL: db.databaseUrl,
        AF_AUTO_REVIEW_DB_SCHEMA: "reviews_here",
        AF_AVAILABLE_MODELS: "a:one,b:two",
        AF_AUTHOR_MODEL: "c:three",
      },
      { store: db.store, auth: createAuthProvider("token", db.store) },
    );
    const ask = (path: string) => open("/admin/api" + path, { authorization: `Bearer ${token}` });

    const app = await ask("/app");
    expect(app.json()).toMatchObject({
      deployed: true,
      schemas: { index: "codebase_index", reviews: "reviews_here" },
    });
    expect(app.headers["cache-control"]).toBe("private, no-store");
    expect((await ask("/overview")).json()).toMatchObject({
      index: { problem: "missing" },
      reviews: { problem: "missing" },
      chats: { data: { working: 0 }, problem: null },
    });
    // Evaluations can use the models of the chats. Auto review runs them, once it says that it does.
    expect((await ask("/evaluations/setup")).json()).toMatchObject({
      models: ["a:one", "b:two", "c:three"],
      judge: "c:three",
      inUse: null,
    });
    expect((await ask("/evaluations/runner")).json()).toMatchObject({ state: "new" });
    // The chats can only be evaluated where the evaluator runs beside them.
    expect(app.json()).toMatchObject({ evaluator: false });
    expect((await ask("/chat-evaluations")).statusCode).toBe(404);
    // Nothing here starts a run unless the deployment names the job.
    expect(app.json()).toMatchObject({ startsRuns: false });
    for (const path of ["/index/start", "/index/job", "/index/job/plan", "/nothing"])
      expect([path, (await ask(path)).statusCode]).toEqual([path, 404]);
  });

  it.skipIf(!hasTestDatabase)(
    "can be to start the job of the index, by whoever is signed in",
    async () => {
      const db = await createTestDatabase();
      onTestFinished(() => db.cleanup());
      const ada = { userId: "u1", displayName: "Ada", email: "ada@example.com", isAdmin: false };
      const auth = {
        id: "token",
        authenticate: async ({ authorization }: { authorization?: string }) =>
          authorization === "Bearer ada" ? ada : null,
      };
      const startJob = vi.fn<StartJob>().mockResolvedValue(null);
      const open = await service({ DATABASE_URL: db.databaseUrl }, { auth }, startJob);
      const start = (token: string) =>
        open("/admin/api/index/start", { authorization: `Bearer ${token}` }, { reset: false });
      expect((await start("eve")).statusCode).toBe(401);
      expect(startJob).not.toHaveBeenCalled();
      const { statusCode, body } = await start("ada");
      expect([statusCode, JSON.parse(body)]).toMatchObject([202, { by: "Ada", reset: false }]);
      expect(startJob).toHaveBeenCalledExactlyOnceWith({});
    },
  );

  it.skipIf(!hasTestDatabase)(
    "let people choose repositories, and look around with their own sign-in",
    async () => {
      const { databaseUrl, close } = await databaseWith("reviews");
      const tokens: (string | undefined)[] = [];
      const gitlab = createServer((request, response) => {
        const { authorization, "private-token": key } = request.headers;
        tokens.push(authorization ?? String(key));
        response.setHeader("content-type", "application/json").end("[]");
      });
      await new Promise<void>((done) => gitlab.listen(0, "127.0.0.1", done));
      onTestFinished(async () => {
        gitlab.close();
        await close();
      });
      const people: Record<string, object> = {
        "Bearer ada": { userId: "u1", displayName: "Ada" },
        "Bearer kim": { userId: "u2", displayName: "Kim" },
      };
      const auth = {
        id: "token",
        authenticate: async ({ authorization = "" }: { authorization?: string }) =>
          people[authorization] ?? null,
      } as unknown as AppOptions["auth"];
      const open = await service(
        {
          DATABASE_URL: databaseUrl,
          AF_GITLAB_ENABLED: "true",
          AF_SCM_GITLAB_URL: `http://127.0.0.1:${(gitlab.address() as AddressInfo).port}`,
          AF_AUTO_REVIEW_GITLAB_TOKEN: "of-the-service",
        },
        { auth },
        undefined,
        async (userId) => (userId === "u1" ? "of-ada" : null),
      );
      const ask = (who: string, path: string, body?: object) =>
        open("/admin/api/reviews/choice" + path, { authorization: `Bearer ${who}` }, body);
      expect((await ask("eve", "")).statusCode).toBe(401);
      expect((await ask("ada", "")).json()).toMatchObject({ hosts: ["gitlab"] });

      expect((await ask("ada", "/open?host=gitlab")).statusCode).toBe(200);
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.every((token) => token?.includes("of-ada"))).toBe(true);
      const asked = tokens.length;
      expect((await ask("kim", "/open?host=gitlab")).statusCode).toBe(409);
      expect(tokens.length).toBe(asked);

      const none = { names: [], except: [] };
      const chosen = { gitlab: { names: ["acme"], except: [] }, github: none };
      expect((await ask("eve", "", { chosen, seen: null })).statusCode).toBe(401);
      expect((await ask("kim", "", { chosen, seen: null })).json()).toMatchObject({
        chosen,
        by: "Kim",
      });
    },
  );

  it.skipIf(!hasTestDatabase)(
    "let people evaluate the chats where the evaluator runs beside them",
    async () => {
      const { databaseUrl, pools, close } = await databaseWith("evaluator");
      onTestFinished(close);
      const auth = {
        id: "token",
        authenticate: async ({ authorization }: { authorization?: string }) =>
          authorization === "Bearer ada" ? { userId: "u1", displayName: "Ada" } : null,
      } as unknown as AppOptions["auth"];
      const open = await service(
        {
          DATABASE_URL: databaseUrl,
          AF_START_ROLES: "api,chat-evaluator",
          AF_AVAILABLE_MODELS: "a:one,b:two",
          AF_DEFAULT_MODEL: "b:two",
        },
        { auth },
      );
      const ask = (path: string, body?: object, who = "ada") =>
        open("/admin/api" + path, { authorization: `Bearer ${who}` }, body);
      expect((await ask("/app")).json()).toMatchObject({ evaluator: true, deployed: true });
      expect((await ask("/chat-evaluations/runner")).json()).toMatchObject({ state: "new" });
      expect((await ask("/chat-evaluations/setup")).json()).toMatchObject({
        available: ["b:two", "a:one"],
        usual: "b:two",
      });
      await pools.evaluator.query("INSERT INTO service(at_once) VALUES(2)");
      const wanted = {
        kind: "chats",
        name: "",
        model: "b:two",
        person: null,
        judge: null,
        tests: ["thanks"],
        tries: 1,
      };
      expect((await ask("/chat-evaluations", wanted, "eve")).statusCode).toBe(401);
      const created = await ask("/chat-evaluations", wanted);
      expect(created.statusCode).toBe(201);
      const { id } = created.json<{ id: string }>();
      expect((await ask(`/chat-evaluations/${id}`)).json()).toMatchObject({
        startedBy: "Ada",
        state: "running",
      });
    },
  );

  it("names the job in full, or not at all", () => {
    const job = (AF_CODEBASE_INDEX_JOB: string) =>
      loadEnv({ DATABASE_URL: NOWHERE, AF_CODEBASE_INDEX_JOB }).AF_CODEBASE_INDEX_JOB;
    const name = "projects/acme/locations/us-east4/jobs/index";
    expect([job(name), job("")]).toEqual([name, undefined]);
    for (const wrong of ["index", name + ":run", name + "/executions/1"])
      expect(() => job(wrong)).toThrow("projects/<project>");
  });
});

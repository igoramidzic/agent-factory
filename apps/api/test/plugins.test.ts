import { createSecretBox, loadEnv } from "@af/core";
import { PgPluginConnections } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { z } from "zod";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { createJiraPlugin } from "../src/plugins";

const base = "https://app.example.test/boxes";
const callback = "/v1/plugins/jira/callback";
const configured = loadEnv({
  AF_JIRA_CLIENT_ID: "test-client",
  AF_JIRA_CLIENT_SECRET: "test-secret",
  AF_JIRA_REDIRECT_URI: base + callback,
});
const site = "https://example.atlassian.net";
const resource = {
  id: "cloud-id",
  url: site,
  scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
};
const tokens = {
  access_token: "private-access",
  refresh_token: "private-refresh",
  expires_in: 3600,
};
const connected = base + "/settings/plugins?jira=connected";
const failed = base + "/settings/plugins?jira=error";
const get = "/v1/plugins";

async function setup({ onTestFinished }: TestContext) {
  const db = await createTestDatabase();
  const { pool, store } = db;
  onTestFinished(() => db.cleanup());
  const grants = new PgPluginConnections(pool, "jira");
  const transport = vi.fn<typeof fetch>();
  const secrets = createSecretBox("test-encryption-key");
  const plugins = createJiraPlugin(configured, grants, secrets, transport);
  const auth = createTokenAuth(store);
  const app = await buildApp({ store, auth, plugins: { jira: plugins } });
  onTestFinished(() => app.close());
  async function principal(email: string) {
    const user = await store.upsertUser({
      email,
      displayName: "Test",
      isAdmin: false,
      scmLogins: {},
    });
    const token = generateToken();
    await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
    return { id: user.id, headers: { authorization: "Bearer " + token } };
  }
  const owner = await principal("owner@example.test");
  const other = await principal("other@example.test");
  async function begin(user = owner) {
    const start = await app.inject({
      method: "POST",
      url: get + "/jira/connect",
      headers: user.headers,
    });
    expect(start.statusCode).toBe(200);
    expect(start.headers["cache-control"]).toContain("no-store");
    expect(start.body).not.toContain("test-secret");
    const url = new URL(start.json<{ url: string }>().url);
    expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "test-client",
      scope: "read:jira-work read:jira-user write:jira-work offline_access",
      redirect_uri: base + callback,
      audience: "api.atlassian.com",
      prompt: "consent",
      response_type: "code",
    });
    expect(start.headers["set-cookie"]).toContain(
      "Path=/boxes" + callback + "; HttpOnly; SameSite=Lax; Max-Age=600; Secure",
    );
    const cookie = String(start.headers["set-cookie"]).split(";")[0]!;
    const state = url.searchParams.get("state")!;
    expect(cookie).not.toContain(state);
    return { cookie, state };
  }
  function finish({ cookie, state }: { cookie: string; state: string }, extra = "code=example") {
    return app.inject({ url: callback + "?state=" + state + "&" + extra, headers: { cookie } });
  }
  return { app, owner, other, transport, begin, finish, plugins, grants, secrets, db, auth };
}

describe.skipIf(!hasTestDatabase)("personal Jira plugin", () => {
  it("shows the unconfigured plugin while protecting account routes", async (ctx) => {
    const { db, auth, owner } = await setup(ctx);
    const app = await buildApp({ store: db.store, auth });
    ctx.onTestFinished(() => app.close());
    for (const [method, url] of [
      ["GET", get],
      ["POST", get + "/jira/connect"],
      ["DELETE", get + "/jira"],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
      const response = await app.inject({ method, url, headers: owner.headers });
      if (method === "GET")
        expect(response.json()).toEqual({
          plugins: [{ id: "jira", configured: false, connected: false }],
        });
      else expect(response.statusCode).toBe(503);
    }
    expect((await app.inject(callback)).statusCode).toBe(503);
  });

  it("requires a matching browser, consumes state once, and isolates connections and disconnects", async (ctx) => {
    const { app, owner, other, transport, begin, finish, plugins, grants, db, secrets } =
      await setup(ctx);
    const session = await begin();
    const stranger = await begin(other);
    expect((await finish({ ...session, cookie: stranger.cookie })).headers.location).toBe(failed);
    expect((await finish({ ...session, cookie: "" })).headers.location).toBe(failed);
    expect(transport).not.toHaveBeenCalled();
    transport
      .mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json([resource]));
    const result = await finish(session);
    expect(result.statusCode).toBe(302);
    expect(result.headers.location).toBe(connected);
    expect(result.headers["referrer-policy"]).toBe("no-referrer");
    expect(result.headers["set-cookie"]).toContain("Max-Age=0");
    expect((await finish(session)).headers.location).toBe(failed);
    expect(transport).toHaveBeenCalledTimes(2);
    const [target, request] = transport.mock.calls[0]!;
    expect(target).toBe("https://auth.atlassian.com/oauth/token");
    expect(request).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(z.string().parse(request?.body))).toEqual({
      grant_type: "authorization_code",
      code: "example",
      client_id: "test-client",
      client_secret: "test-secret",
      redirect_uri: base + callback,
    });
    expect(transport.mock.calls[1]).toMatchObject([
      "https://api.atlassian.com/oauth/token/accessible-resources",
      {
        headers: { Authorization: "Bearer private-access" },
        redirect: "error",
      },
    ]);
    const status = await app.inject({ url: get, headers: owner.headers });
    expect(status.json()).toEqual({
      plugins: [{ id: "jira", connected: true, configured: true, site }],
    });
    expect(status.headers["cache-control"]).toContain("no-store");
    const sealed = await grants.read(owner.id);
    expect(sealed).toBeTruthy();
    expect(sealed).not.toContain("private-");
    const active = await plugins.access(owner.id);
    expect(active?.connectionId).toBeTypeOf("string");
    expect(active).toEqual({
      accessToken: tokens.access_token,
      cloudId: "cloud-id",
      site,
      connectionId: active?.connectionId,
    });
    await db.pool.query("UPDATE plugin_connections SET sealed=$1 WHERE user_id=$2", [
      sealed,
      other.id,
    ]);
    expect(await plugins.access(other.id)).toBeNull();
    expect((await app.inject({ url: get, headers: other.headers })).json()).toEqual({
      plugins: [{ id: "jira", connected: false, configured: true }],
    });
    await db.pool.query("UPDATE plugin_connections SET sealed=$1 WHERE user_id=$2", [
      secrets.seal("another-provider-private-token"),
      other.id,
    ]);
    expect(await plugins.access(other.id)).toBeNull();
    for (const user of [other, owner]) {
      const result = await app.inject({
        method: "DELETE",
        url: get + "/jira",
        headers: user.headers,
      });
      expect(result.json()).toEqual({ ok: true });
      expect(!!(await plugins.access(owner.id))).toBe(user === other);
    }
    expect(await grants.read(owner.id)).toBeNull();
  });

  it("rejects denied, incomplete and ambiguous grants without leaking OAuth errors or overwriting a connection", async (ctx) => {
    const { plugins, grants, secrets, owner, transport, begin, finish } = await setup(ctx);
    const auth = await begin();
    expect((await finish(auth, "error=denied")).headers.location).toBe(failed);
    expect((await finish(auth)).headers.location).toBe(failed);
    expect(transport).not.toHaveBeenCalled();
    transport
      .mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json([resource]));
    expect((await finish(await begin())).headers.location).toBe(connected);
    const first = await plugins.access(owner.id);
    const sites = [
      resource,
      { ...resource, id: "different", url: "https://different.atlassian.net" },
    ];
    transport.mockResolvedValueOnce(new Response("private", { status: 502 }));
    expect((await finish(await begin())).headers.location).toBe(failed);
    for (const result of [sites, [{ ...resource, scopes: ["read:jira-work"] }]]) {
      transport
        .mockResolvedValueOnce(Response.json(tokens))
        .mockResolvedValueOnce(Response.json(result));
      expect((await finish(await begin())).headers.location).toBe(failed);
      expect(await plugins.access(owner.id)).toEqual(first);
    }
    const pinned = createJiraPlugin(
      { ...configured, AF_JIRA_SITE: site },
      grants,
      secrets,
      transport,
    );
    const { state, cookie } = await begin();
    transport
      .mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json(sites));
    expect((await pinned.callback({ state, code: "good" }, cookie)).url).toBe(connected);
    expect((await pinned.access(owner.id))?.connectionId).not.toBe(first?.connectionId);
  });

  it("serializes rotating refresh tokens, retains them after an outage and disconnects on revocation", async (ctx) => {
    const { owner, transport, begin, finish, plugins, grants, secrets } = await setup(ctx);
    transport
      .mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 10 }))
      .mockResolvedValueOnce(Response.json([resource]));
    expect((await finish(await begin())).headers.location).toBe(connected);
    const sealed = await grants.read(owner.id);
    transport.mockRejectedValueOnce(new Error("private"));
    await expect(plugins.access(owner.id)).rejects.toMatchObject({
      code: "jira_unavailable",
      message: "Jira is unavailable. Try again later.",
    });
    expect(await grants.read(owner.id)).toBe(sealed);
    transport.mockResolvedValueOnce(
      Response.json({ ...tokens, access_token: "new", refresh_token: "rotated" }),
    );
    const accesses = await Promise.all([plugins.access(owner.id), plugins.access(owner.id)]);
    expect(accesses[0]?.accessToken).toBe("new");
    expect(accesses[1]).toEqual(accesses[0]);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(JSON.parse(z.string().parse(transport.mock.calls[3]![1]?.body))).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "private-refresh",
    });
    const stored = z.object({ refreshToken: z.string(), connectionId: z.uuid() });
    const active = stored.parse(JSON.parse(secrets.open((await grants.read(owner.id))!)!));
    expect(active.refreshToken).toBe("rotated");
    expect(active.connectionId).toBe(stored.parse(JSON.parse(secrets.open(sealed!)!)).connectionId);
    transport
      .mockResolvedValueOnce(Response.json({ ...tokens, expires_in: 10 }))
      .mockResolvedValueOnce(Response.json([resource]));
    expect((await finish(await begin())).headers.location).toBe(connected);
    transport.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 403 }));
    expect(await plugins.access(owner.id)).toBeNull();
    expect(await grants.read(owner.id)).toBeNull();
    expect((await plugins.status(owner.id)).connected).toBe(false);
  });
});

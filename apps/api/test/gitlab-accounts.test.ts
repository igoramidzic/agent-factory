import { randomUUID } from "node:crypto";
import { createSecretBox, loadEnv } from "@af/core";
import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import { resolveSecretKey } from "@af/db";
import { openGitLabCredentials, ScmError, type GitLabDirectory } from "@af/scm-gitlab";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { parseAllowList } from "../src/allow-list";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { createGitLabConnect } from "../src/gitlab";
import { createGitLabAccounts } from "../src/gitlab-accounts";
import { conversationRepositories } from "../src/repositories";

/** GitLab as three tokens see it: a good one, one without the api scope, and anything else. */
function directoryFor(token: string): GitLabDirectory {
  const known: Record<string, { id: string; login: string; scopes: string[] }> = {
    "glpat-igor": { id: "7", login: "igor", scopes: ["api"] },
    "glpat-igor-new": { id: "7", login: "igor", scopes: ["api"] },
    "glpat-readonly": { id: "7", login: "igor", scopes: ["read_api"] },
    "glpat-stranger": { id: "9", login: "stranger", scopes: ["api"] },
    // Another GitLab account that took igor's username after a rename.
    "glpat-new-igor": { id: "8", login: "igor", scopes: ["api"] },
    "oauth-igor-1": { id: "7", login: "igor", scopes: [] },
    "oauth-igor-2": { id: "7", login: "igor", scopes: [] },
    "oauth-igor-3": { id: "7", login: "igor", scopes: [] },
  };
  const account = known[token];
  const refuse = () => Promise.reject(new ScmError("401 Unauthorized", 401));
  return {
    url: "https://gitlab.example.test",
    whoami: () =>
      account
        ? Promise.resolve({ id: account.id, login: account.login, name: "Igor A", email: null })
        : refuse(),
    // GitLab reads a token's own scopes for access tokens only.
    tokenInfo: () =>
      account && !token.startsWith("oauth-")
        ? Promise.resolve({ name: "t", scopes: account.scopes, expiresAt: null })
        : refuse(),
    listProjects: () =>
      Promise.resolve([
        {
          path: `group/${token}`,
          description: "",
          defaultBranch: "main",
          url: "",
          role: "developer",
          canPush: true,
          archived: false,
        },
      ]),
    getProject: () => Promise.resolve(null),
  };
}

describe.skipIf(!hasTestDatabase)("signing in with a GitLab access token", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let secretKey: string;

  beforeAll(async () => {
    db = await createTestDatabase();
    const secret = await resolveSecretKey(db.pool, undefined);
    expect(secret.source).toBe("database");
    // The key is made once and found again.
    expect((await resolveSecretKey(db.pool, undefined)).key).toBe(secret.key);
    expect(await resolveSecretKey(db.pool, "a-configured-secret-key")).toEqual({
      key: "a-configured-secret-key",
      source: "configured",
    });
    secretKey = secret.key;
    const gitlabSignIn = createGitLabAccounts({
      url: "https://gitlab.example.test",
      store: db.store,
      secrets: createSecretBox(secretKey),
      signup: { mode: "allowlist", allow: parseAllowList(" @IGOR, ") },
      directoryFor,
    });
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      gitlabSignIn,
      gitlab: createGitLabConnect({
        url: "https://gitlab.example.test",
        directory: (userId) => gitlabSignIn.directoryForUser(userId),
        store: db.store,
        catalogPath: null,
      }),
    });
  });
  afterAll(async () => {
    await app.close();
    await db.cleanup();
  });

  const signIn = (token: string, address = "192.0.2.1") =>
    app.inject({
      method: "POST",
      url: "/v1/auth/gitlab",
      payload: { token },
      headers: { "x-forwarded-for": address },
    });

  it("limits how often one address may try", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const guess = async (address: string) => (await signIn("glpat-guess", address)).statusCode;
    const refused = (await signIn("glpat-guess", "192.0.2.7")).statusCode;
    expect(refused).toBe(401);
    for (let i = 1; i < 20; i++) expect(await guess("192.0.2.7")).toBe(refused);
    expect(await guess("192.0.2.7")).toBe(429);
    expect(await guess("192.0.2.8")).toBe(refused);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await guess("192.0.2.7")).toBe(refused);
  });

  it("gives a factory token for a GitLab token, and keeps the GitLab one sealed", async () => {
    const response = await signIn("glpat-igor");
    expect(response.statusCode).toBe(200);
    const body = response.json<{ token: string; login: string; user: { id: string } }>();
    expect(body.login).toBe("igor");
    expect(body.token.startsWith("af_")).toBe(true);

    const me = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(me.statusCode).toBe(200);

    const account = await db.store.getScmAccountForUser(body.user.id, "gitlab");
    expect(account?.credentials).not.toContain("glpat-igor");
    expect(openGitLabCredentials(createSecretBox(secretKey), account?.credentials)).toEqual({
      accessToken: "glpat-igor",
    });
    expect(
      openGitLabCredentials(createSecretBox("another-key-entirely"), account!.credentials),
    ).toBeNull();

    // What they can pick from is what their own token reaches.
    const status = await app.inject({
      method: "GET",
      url: "/v1/gitlab",
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(status.json<{ projects: { slug: string }[] }>().projects[0]?.slug).toBe(
      "group/glpat-igor",
    );
  });

  it("is the same person on the next sign-in, with the newer token stored", async () => {
    const first = (await signIn("glpat-igor")).json<{ user: { id: string } }>();
    const second = (await signIn("glpat-igor-new")).json<{ user: { id: string } }>();
    expect(second.user.id).toBe(first.user.id);
    const account = await db.store.getScmAccountForUser(first.user.id, "gitlab");
    expect(openGitLabCredentials(createSecretBox(secretKey), account?.credentials)).toEqual({
      accessToken: "glpat-igor-new",
    });
  });

  it("refuses a token GitLab refuses, one without api, and people not on the list", async () => {
    const unknown = await signIn("glpat-nonsense");
    expect(unknown.statusCode).toBe(401);
    const readonly = await signIn("glpat-readonly");
    expect(readonly.statusCode).toBe(400);
    expect(readonly.json<{ error: { message: string } }>().error.message).toContain("read_api");
    const stranger = await signIn("glpat-stranger");
    expect(stranger.statusCode).toBe(403);
  });

  it("does not give someone's account to another GitLab account with their old username", async () => {
    const igor = (await signIn("glpat-igor")).json<{ user: { id: string } }>();
    const other = await signIn("glpat-new-igor");
    expect(other.statusCode).toBe(403);
    expect(other.json<{ error: { code: string } }>().error.code).toBe("signup_not_allowed");
    expect((await db.store.getScmAccountForUser(igor.user.id, "gitlab"))?.subject).toBe("7");
  });

  it("is not there unless it is switched on", async () => {
    const plain = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    const response = await plain.inject({
      method: "POST",
      url: "/v1/auth/gitlab",
      payload: { token: "glpat-igor" },
    });
    expect(response.statusCode).toBe(404);
    await plain.close();
  });
});

describe.skipIf(!hasTestDatabase)("signing in through GitLab's OAuth", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let now = 1_700_000_000_000;
  const tokenRequests: URLSearchParams[] = [];
  let issued = 0;
  const gitlabFetch: typeof fetch = async (_url, init) => {
    const body = new URLSearchParams(init?.body as string);
    tokenRequests.push(body);
    if (body.get("code") === "bad-code") {
      return new Response(
        JSON.stringify({ error: "invalid_grant", error_description: "The code is invalid" }),
        { status: 400 },
      );
    }
    issued += 1;
    return new Response(
      JSON.stringify({
        access_token: `oauth-igor-${issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 7200,
      }),
      { status: 200 },
    );
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    const secret = await resolveSecretKey(db.pool, undefined);
    const gitlabSignIn = createGitLabAccounts({
      url: "https://gitlab.example.test",
      store: db.store,
      secrets: createSecretBox(secret.key),
      signup: { mode: "allowlist", allow: new Set(["igor"]) },
      oauth: { clientId: "app-id", fetch: gitlabFetch },
      directoryFor,
      now: () => now,
    });
    app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      gitlabSignIn,
      privateRepositories: conversationRepositories(
        db.store,
        loadEnv({ AF_GITLAB_SIGNIN: "true", AF_SCM_GITLAB_URL: "https://gitlab.example.test" }),
        gitlabSignIn.tokenForUser,
      ),
      gitlab: createGitLabConnect({
        url: "https://gitlab.example.test",
        directory: (userId) => gitlabSignIn.directoryForUser(userId),
        store: db.store,
        catalogPath: null,
      }),
    });
  });
  afterAll(async () => {
    await app.close();
    await db.cleanup();
  });

  const verifier = "v".repeat(43);

  it("tells the page which application to sign in with", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/auth/gitlab/oauth" });
    expect(response.json()).toEqual({
      url: "https://gitlab.example.test",
      clientId: "app-id",
      scope: "api",
    });
  });

  it("trades the code for a factory token, and refreshes GitLab's token when it runs out", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/gitlab/oauth",
      payload: { code: "good-code", codeVerifier: verifier, redirectUri: "https://af.test/x/" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ token: string; login: string }>();
    expect(body.login).toBe("igor");
    const headers = { authorization: `Bearer ${body.token}` };

    const first = await app.inject({ method: "GET", url: "/v1/gitlab", headers });
    expect(first.json<{ projects: { slug: string }[] }>().projects[0]?.slug).toBe(
      "group/oauth-igor-1",
    );
    expect(tokenRequests).toHaveLength(1);

    // Two hours on, the stored token has expired: the next read refreshes it.
    now += 2 * 60 * 60_000;
    const later = await app.inject({ method: "GET", url: "/v1/gitlab", headers });
    expect(later.json<{ projects: { slug: string }[] }>().projects[0]?.slug).toBe(
      "group/oauth-igor-2",
    );
    expect(tokenRequests.at(-1)?.get("refresh_token")).toBe("refresh-1");
  });

  it("starts a chat from a saved environment after GitLab's token runs out", async () => {
    const signedIn = await app.inject({
      method: "POST",
      url: "/v1/auth/gitlab/oauth",
      payload: { code: "good-code", codeVerifier: verifier, redirectUri: "https://af.test/x/" },
    });
    const { token, user } = signedIn.json<{ token: string; user: { id: string } }>();
    const headers = { authorization: `Bearer ${token}` };
    await db.store.syncWorkspace({
      userId: user.id,
      provider: "gitlab",
      key: "gitlab",
      name: "GitLab",
      repos: () =>
        ["api", "web", "docs"].map((name) => ({
          name,
          slug: "group/" + name,
          description: "",
          defaultBranch: "main",
        })),
    });
    // GitLab accepts only the token it issued last.
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).get("authorization") === `Bearer oauth-igor-${issued}`
        ? Response.json({ commit: { id: "a".repeat(40) } })
        : new Response(null, { status: 401 }),
    );
    try {
      const catalog = await app.inject({ method: "GET", url: "/v1/catalog", headers });
      const tla = catalog.json<{ tlas: { key: string }[] }>().tlas[0]!.key;
      const [api, web, docs] = ["api", "web", "docs"].map((repo) => ({ tla, repo }));
      const saved = await app.inject({
        method: "POST",
        url: "/v1/environments",
        headers,
        payload: { name: "Everything", profile: "node", repositories: [api, web, docs] },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const { id, version } = saved.json<{ id: string; version: number }>();
      const refreshes = () => tokenRequests.filter((body) => body.has("refresh_token")).length;
      const before = refreshes();

      // Nobody opens the repository picker in between, which would refresh the token too.
      now += 3 * 60 * 60_000;
      const chat = await app.inject({
        method: "POST",
        url: "/v1/conversations",
        headers,
        payload: {
          requestId: randomUUID(),
          prompt: "What do these do?",
          ...api,
          contextRepos: [web, docs],
          environment: { id, version },
        },
      });
      expect(chat.statusCode, chat.body).toBe(201);
      expect(refreshes()).toBe(before + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says so when GitLab refuses the code", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/gitlab/oauth",
      payload: { code: "bad-code", codeVerifier: verifier, redirectUri: "https://af.test/x/" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { message: string } }>().error.message).toContain(
      "The code is invalid",
    );
  });

  it("is not there without an OAuth application", async () => {
    const plain = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    const response = await plain.inject({ method: "GET", url: "/v1/auth/gitlab/oauth" });
    expect(response.statusCode).toBe(404);
    await plain.close();
  });
});

describe.skipIf(!hasTestDatabase)("GitLab as a plugin", () => {
  async function setUp(oauth = true) {
    const db = await createTestDatabase();
    onTestFinished(() => db.cleanup());
    const { store } = db;
    const accounts = createGitLabAccounts({
      url: "https://gitlab.example.test/",
      store,
      secrets: createSecretBox("a-test-secret-key-long-enough"),
      directoryFor,
      ...(oauth && {
        oauth: {
          clientId: "app-id",
          fetch: async (_url, init) =>
            /^good-code-\d$/.test(new URLSearchParams(init?.body as string).get("code") ?? "")
              ? Response.json({
                  access_token:
                    "oauth-igor-" + new URLSearchParams(init?.body as string).get("code")!.at(-1),
                  refresh_token: "r",
                  expires_in: 7200,
                })
              : Response.json({ error: "invalid_grant" }, { status: 400 }),
        },
      }),
    });
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      plugins: { jira: undefined, gitlab: accounts },
      gitlab: createGitLabConnect({
        url: "https://gitlab.example.test",
        directory: (userId) => accounts.directoryForUser(userId),
        store,
        catalogPath: null,
        plugin: true,
      }),
    });
    onTestFinished(() => app.close());
    async function person(email: string) {
      const user = await store.upsertUser({
        email,
        displayName: email,
        isAdmin: false,
        scmLogins: {},
      });
      const token = generateToken();
      await store.createApiToken({ userId: user.id, name: "test", tokenHash: hashToken(token) });
      const headers = { authorization: "Bearer " + token };
      const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
        app.inject({ method, url, headers, ...(payload && { payload }) });
      return {
        connect: (payload: object) => call("POST", "/v1/plugins/gitlab/connect", payload),
        disconnect: () => call("DELETE", "/v1/plugins/gitlab"),
        projects: async () => (await call("GET", "/v1/gitlab")).json<Record<string, unknown>>(),
        plugin: async () =>
          (await call("GET", "/v1/plugins"))
            .json<{ plugins: { id: string }[] }>()
            .plugins.find(({ id }) => id === "gitlab"),
      };
    }
    return { app, person };
  }
  const site = "https://gitlab.example.test";
  const oauth = { url: site, clientId: "app-id", scope: "api" };
  const none = { id: "gitlab", configured: true, connected: false, site, oauth };
  /** What the browser comes back with from GitLab's page. */
  const agreed = (code: string) => ({
    code,
    codeVerifier: "v".repeat(43),
    redirectUri: "https://af.test/x/",
  });

  it("connects someone who is signed in, and lets go of the account again", async () => {
    const { person } = await setUp();
    const ada = await person("ada@example.test");
    expect(await ada.plugin()).toEqual(none);
    expect(await ada.projects()).toMatchObject({ connectable: true, projects: [] });

    expect((await ada.connect(agreed("good-code-1"))).json()).toEqual({ ok: true });
    expect(await ada.plugin()).toEqual({ ...none, connected: true, account: "igor" });
    const listed = await ada.projects();
    expect(listed).toMatchObject({ projects: [{ slug: "group/oauth-igor-1" }] });
    expect(listed).not.toHaveProperty("connectable");

    // It belongs to one person at a time.
    const sam = await person("sam@example.test");
    const taken = await sam.connect(agreed("good-code-2"));
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ error: { code: "gitlab_in_use" } });
    expect(await sam.plugin()).toEqual(none);

    expect((await ada.disconnect()).statusCode).toBe(200);
    expect(await ada.plugin()).toEqual(none);
    expect((await sam.connect(agreed("good-code-2"))).statusCode).toBe(200);
  });

  it("says why GitLab refused, without ending the session", async () => {
    const { person } = await setUp();
    const ada = await person("ada@example.test");
    const refused = await ada.connect(agreed("bad-code"));
    expect([refused.statusCode, refused.json()]).toMatchObject([
      400,
      { error: { code: "gitlab_refused" } },
    ]);
    expect(await ada.plugin()).toEqual(none);
  });

  it("takes no access token", async () => {
    const { person } = await setUp();
    const ada = await person("ada@example.test");
    for (const body of [{ token: "glpat-igor" }, {}])
      expect((await ada.connect(body)).statusCode).toBe(400);
    expect(await ada.plugin()).toEqual(none);
  });

  it("cannot be connected without an application at GitLab", async () => {
    const { person } = await setUp(false);
    const ada = await person("ada@example.test");
    expect(await ada.plugin()).toEqual({
      id: "gitlab",
      configured: false,
      connected: false,
      site,
    });
    const refused = await ada.connect(agreed("good-code-1"));
    expect([refused.statusCode, refused.json()]).toMatchObject([
      503,
      { error: { code: "plugin_disabled" } },
    ]);
  });

  it("signs nobody in", async () => {
    const { app, person } = await setUp();
    await person("ada@example.test");
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/gitlab",
      payload: { token: "glpat-igor" },
    });
    expect(response.statusCode).toBe(404);
  });
});

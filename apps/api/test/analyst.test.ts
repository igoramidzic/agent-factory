import { createAccountClient, createClient, listAllEvents } from "@af/client/browser";
import { AnalystAccessError, createSecretBox, loadEnv } from "@af/core";
import { createGitFixture, ScriptedModel } from "@af/core/testing";
import { syncCatalog } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, vi } from "vitest";
import { createAnalyst } from "../src/analyst";
import { buildApp } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { startConversations } from "../src/conversations";
import { conversationDiscovery } from "../src/discovery";
import { conversationRepositories } from "../src/repositories";
import { createGitLabAccounts } from "../src/gitlab-accounts";
import { CLIENT_ID, ISSUER, fakeProvider, idToken } from "./oidc-fixture";

const env = loadEnv({
  AF_GITLAB_SIGNIN: "true",
  AF_WEB_BASE_PATH: "/boxes",
  AF_CODEBASE_ANALYST_URL: "https://graph.example.test/agent/code",
  AF_CODEBASE_ANALYST_OIDC_ISSUER: ISSUER,
  AF_CODEBASE_ANALYST_OIDC_CLIENT_ID: CLIENT_ID,
  AF_SECRET_KEY: "test-only-secret-key",
});
const email = "user@example.test";
const input = {
  redirectUri: "https://app.example.test/boxes/",
  nonce: "test-nonce-123456",
  code: "valid",
  codeVerifier: "a".repeat(48),
};
function service() {
  const provider = fakeProvider();
  const claims = {
    email,
    nonce: input.nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
    email_verified: true,
  };
  const identity = idToken(claims);
  provider.codes.set("valid", identity);
  provider.codes.set("mismatch", idToken({ ...claims, email: "other@example.test" }));
  provider.codes.set("unverified", idToken({ ...claims, email_verified: false }));
  provider.codes.set("expired", idToken({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 }));
  const graph = vi.fn<typeof fetch>(
    async () =>
      new Response(
        'event: step\ndata: private\n\ndata: {"type":"delta","text":"Upstream evidence"}\n\ndata: [DONE]\n\n',
        {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        },
      ),
  );
  const transport: typeof fetch = (url, init) =>
    typeof url === "string" && url.startsWith(ISSUER)
      ? provider.fetch(url, init)
      : graph(url, init);
  return { identity, graph, transport, tokenRequests: provider.tokenRequests };
}

it
  .skipIf(!hasTestDatabase)
  .for([undefined, "https://app.example.test/", "https://app.example.test/login/callback"])(
  "connects one GitLab session and researches in default and saved chats with root callback %s",
  async (rootRedirectUri, { onTestFinished }) => {
    const login = { ...input, redirectUri: rootRedirectUri ?? input.redirectUri };
    const redirect = rootRedirectUri ? { rootRedirectUri } : {};
    const db = await createTestDatabase();
    const { store, pool } = db;
    const fixture = await createGitFixture({ "app.ts": "export const example = 12" });
    const { graph, transport, identity, tokenRequests } = service();
    const analyst = createAnalyst(
      { ...env, AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI: rootRedirectUri },
      store,
      transport,
    )!;
    const gitlabSignIn = createGitLabAccounts({
      store,
      secrets: createSecretBox(env.AF_SECRET_KEY!),
      url: "https://gitlab.example.test",
      signup: { mode: "open", allow: new Set() },
      directoryFor: () => ({
        url: "https://gitlab.example.test",
        whoami: async () => ({ id: "7", login: "test", name: "Tester", email }),
        tokenInfo: async () => ({ name: "personal", scopes: ["api"], expiresAt: null }),
        listProjects: async () => [],
        getProject: async () => null,
      }),
    });
    const repositories = conversationRepositories(store, env);
    const discovery = conversationDiscovery(store, env, repositories);
    const app = await buildApp({
      store,
      auth: createTokenAuth(store),
      gitlabSignIn,
      analyst,
      privateRepositories: repositories,
      discovery,
    });

    onTestFinished(async () => {
      await app.close();
      await fixture.cleanup();
      await db.cleanup();
    });
    const ref = { tla: "DEV", repo: "app" };
    await syncCatalog(
      pool,
      {
        version: 1,
        defaults: { scmProvider: "git" },
        users: [{ email, name: "Tester", admin: false, scm: {} }],
        tlas: [
          {
            key: "DEV",
            name: "Dev",
            description: "",
            submission: "members",
            members: [email],
            repos: [
              { name: "app", slug: fixture.path, aliases: [], description: "", readOnly: true },
            ],
          },
        ],
      },
      { scmProvider: "git" },
    );
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const guest = createAccountClient({ baseUrl });
    await expect(guest.analystConfig()).rejects.toMatchObject({ status: 401 });
    await expect(guest.oidcConfig()).rejects.toMatchObject({ status: 404 });
    const { token, user } = await guest.gitlabLogin("glpat-simulated-access");
    const account = createAccountClient({ baseUrl, token });
    const api = createClient({ baseUrl, token });
    const other = createClient({
      baseUrl,
      token: (await guest.gitlabLogin("glpat-other-session")).token,
    });
    const ordinary = generateToken();
    await store.createApiToken({
      userId: user.id,
      name: "gitlab sign-in",
      tokenHash: hashToken(ordinary),
    });
    await expect(
      createAccountClient({ baseUrl, token: ordinary }).analystConfig(),
    ).rejects.toMatchObject({ status: 403 });
    expect((await api.me()).analyst).toEqual({ connected: false, ...redirect });
    expect(await account.analystConfig()).toEqual({
      authorizationEndpoint: ISSUER + "/v1/authorize",
      clientId: CLIENT_ID,
      scope: "openid email",
    });
    for (const code of ["mismatch", "unverified", "bad-code", "expired"]) {
      await expect(account.connectAnalyst({ ...login, code })).rejects.toMatchObject({
        status: 403,
      });
    }
    const count = tokenRequests.length;
    for (const redirectUri of rootRedirectUri
      ? [
          input.redirectUri,
          "https://other.example.test/",
          "https://app.example.test",
          rootRedirectUri + "?next=boxes",
        ]
      : ["https://app.example.test/"]) {
      await expect(account.connectAnalyst({ ...login, redirectUri })).rejects.toMatchObject({
        status: 403,
      });
    }
    expect(tokenRequests).toHaveLength(count);
    expect(await account.connectAnalyst(login)).toEqual({ ok: true });
    expect(tokenRequests.at(-1)?.get("redirect_uri")).toBe(login.redirectUri);
    expect((await api.me()).analyst).toEqual({ connected: true, ...redirect });
    expect((await other.me()).analyst).toEqual({ connected: false, ...redirect });
    expect(graph).not.toHaveBeenCalled();

    const question = "Who calls app?";
    const models = new ScriptedModel((_, request) =>
      request.tools.some((t) => t.name === "ask_codebase_analyst")
        ? [
            [{ tool: "ask_codebase_analyst", input: { question } }],
            [{ text: "Analyst found one caller." }],
          ]
        : [[{ text: "No graph." }]],
    );
    const warn = vi.fn();
    const stop = await startConversations(store, models, env, warn, {
      repositories,
      discovery,
      analyst: analyst.forTask,
    });
    onTestFinished(stop);
    const { id, version } = await api.saveProject({
      name: "Test",
      profile: "auto",
      repositories: [ref],
    });
    for (const saved of [false, true]) {
      const chat = await api.createConversation({
        prompt: "Look for callers. Local note.",
        requestId: crypto.randomUUID(),
        ...(saved && { ...ref, environment: { id, version } }),
      });
      await vi.waitFor(async () => expect((await api.getTask(chat.id)).status).toBe("completed"), {
        timeout: 8000,
      });
      expect(models.requests.at(-1)?.tools).toContainEqual({
        name: saved ? "read_file" : "search_repositories",
      });
      expect(JSON.stringify(models.requests.at(-1)?.messages)).toContain("Upstream evidence");
      if (saved) expect(models.requests.at(-1)?.system).toContain("DEV/app");
      const events = await listAllEvents(api, chat.id);
      expect(
        events.some(
          (event) =>
            event.type === "agent.tool" &&
            event.payload.tool === "ask_codebase_analyst" &&
            event.payload.phase === "finished" &&
            event.payload.isError === false,
        ),
      ).toBe(true);
      const stored = JSON.stringify([
        chat,
        events,
        await store.loadTranscript(chat.id),
        await api.me(),
      ]);
      for (const secret of [
        "Upstream evidence",
        question,
        identity,
        "provider-access",
        token,
        "glpat-",
      ])
        expect(stored).not.toContain(secret);
      await other.sendMessage(chat.id, {
        text: "Follow-up",
        requestId: crypto.randomUUID(),
        turn: { intent: "ask" },
      });
      await vi.waitFor(async () => expect((await api.getTask(chat.id)).status).toBe("completed"), {
        timeout: 8000,
      });
      expect(models.requests.at(-1)?.tools).not.toContainEqual({ name: "ask_codebase_analyst" });
      expect(models.requests.at(-1)?.system).toContain("Reconnect Codebase Analyst in Account");
    }
    expect(warn).not.toHaveBeenCalled();
    expect(graph).toHaveBeenCalledTimes(2);
    for (const [url, init] of graph.mock.calls) {
      expect(url).toBe("https://graph.example.test/agent/code/chat/stream");
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer provider-access",
          "X-ID-Token": identity,
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ message: question, history: [] }),
      });
    }
    expect(JSON.stringify(models.requests)).not.toContain(identity);
    await account.logout();
  },
);

async function connected() {
  const { transport, graph } = service();
  const analystGrant = vi.fn(async (): Promise<string | null> => null);
  const connectAnalyst = vi.fn(
    async (_user: string, _hash: string, grant: { sealed: string; expiresAt: Date }) => {
      analystGrant.mockResolvedValue(grant.sealed);
      return true;
    },
  );
  const store = { analystGrant, connectAnalyst };
  const analyst = createAnalyst(env, store, transport)!;
  const user = { userId: "owner", email, displayName: "User", isAdmin: false };
  await analyst.connect(user, "hash", input);
  return {
    analyst,
    user,
    graph,
    transport,
    store,
    task: analyst.forTask("chat", "owner"),
    signal: new AbortController().signal,
  };
}

it("skips unused authorizations and rejects switched targets or sessions before sharing evidence", async () => {
  const { graph, transport, store, task, signal } = await connected();
  expect(createAnalyst(loadEnv({}), store, transport)).toBeUndefined();
  await task.checkAccess();
  expect(store.analystGrant).not.toHaveBeenCalled();
  const changed = createAnalyst(
    { ...env, AF_CODEBASE_ANALYST_URL: "https://other.example.test" },
    store,
    transport,
  )!;
  await expect(changed.forTask("chat", "owner").ask("question", signal)).rejects.toBeInstanceOf(
    AnalystAccessError,
  );
  expect(graph).not.toHaveBeenCalled();
  store.analystGrant.mockResolvedValueOnce(null);
  await expect(task.ask("question", signal)).rejects.toBeInstanceOf(AnalystAccessError);
  expect(graph).not.toHaveBeenCalled();
  await expect(task.ask("question", signal)).resolves.toEqual("Upstream evidence");
  store.analystGrant.mockResolvedValue(null);
  await expect(task.checkAccess()).rejects.toBeInstanceOf(AnalystAccessError);
});

it("discards revoked, non-streaming, failed or credential-echoing responses", async () => {
  const { graph, store, task, signal } = await connected();
  for (const status of [200, 401, 403, 500]) {
    graph.mockResolvedValueOnce(new Response("private", { status }));
    await expect(task.ask("question", signal)).rejects.toThrow(
      [401, 403].includes(status) ? AnalystAccessError : "unavailable",
    );
  }
  graph.mockResolvedValueOnce(
    new Response("data: provider-access\n\n", { headers: { "content-type": "text/event-stream" } }),
  );
  await expect(task.ask("question", signal)).rejects.toThrow("Unsafe");
  const sealed = await store.analystGrant();
  store.analystGrant.mockResolvedValueOnce(sealed).mockResolvedValueOnce(null);
  await expect(task.ask("question", signal)).rejects.toBeInstanceOf(AnalystAccessError);
});

it("aborts the upstream request on cancellation without replaying it", async () => {
  const { graph, task } = await connected();
  const cancel = new AbortController();
  graph.mockImplementationOnce(async (_, init) => {
    cancel.abort();
    init?.signal?.throwIfAborted();
    return Response.error();
  });
  await expect(task.ask("question", cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(graph).toHaveBeenCalledTimes(1);
});

it("accepts missing email claims only from the corresponding verified UserInfo subject", async () => {
  const { store, user } = await connected();
  const provider = fakeProvider();
  const code = "no-email";
  provider.codes.set(
    code,
    idToken({ nonce: input.nonce, exp: Math.floor(Date.now() / 1000) + 100 }),
  );
  let sub = "other";
  const transport: typeof fetch = async (url, init) => {
    if (url === ISSUER + "/userinfo") {
      expect(init).toMatchObject({
        headers: { Authorization: "Bearer provider-access" },
        redirect: "error",
      });
      return Response.json({ sub, email, email_verified: true });
    }
    const response = await provider.fetch(url, init);
    return typeof url === "string" && url.includes("openid-configuration")
      ? Response.json({
          ...((await response.json()) as object),
          userinfo_endpoint: ISSUER + "/userinfo",
        })
      : response;
  };
  const analyst = createAnalyst(env, store, transport)!;
  await expect(analyst.connect(user, "hash", { ...input, code })).rejects.toMatchObject({
    status: 403,
  });
  sub = "00u1";
  await expect(analyst.connect(user, "hash", { ...input, code })).resolves.toEqual({ ok: true });
  store.connectAnalyst.mockResolvedValueOnce(false);
  await expect(analyst.connect(user, "hash", { ...input, code })).rejects.toMatchObject({
    status: 403,
  });
  const disabled = createAnalyst(env, store, async () =>
    Response.json({ issuer: "another-provider" }),
  )!;
  await expect(disabled.config()).rejects.toMatchObject({ status: 502 });
});

it("rejects a popup target on a different origin from the configured issuer", async () => {
  const { store } = await connected();
  const analyst = createAnalyst(
    { ...env, AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI: "https://app.example.test/" },
    store,
    async () =>
      Response.json({
        issuer: ISSUER,
        authorization_endpoint: "https://other.example.test/authorize",
        token_endpoint: ISSUER + "/v1/token",
        jwks_uri: ISSUER + "/v1/keys",
      }),
  )!;
  await expect(analyst.config()).rejects.toMatchObject({
    status: 502,
    code: "analyst_unavailable",
  });
});

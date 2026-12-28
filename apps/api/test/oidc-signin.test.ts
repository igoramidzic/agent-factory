import { createTestDatabase, hasTestDatabase, type TestDatabase } from "@af/db/testing";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseAllowList } from "../src/allow-list";
import { buildApp } from "../src/app";
import { createTokenAuth, hashToken } from "../src/auth";
import { createOidcSignIn, type OidcSignInOptions } from "../src/oidc-signin";

import { ISSUER, CLIENT_ID, NOW, idToken, fakeProvider } from "./oidc-fixture";

describe.skipIf(!hasTestDatabase)("signing in with a company identity provider", () => {
  let db: TestDatabase;
  const provider = fakeProvider();
  const apps: FastifyInstance[] = [];

  async function appWith(overrides: Partial<OidcSignInOptions> = {}) {
    const app = await buildApp({
      store: db.store,
      auth: createTokenAuth(db.store),
      oidcSignIn: createOidcSignIn({
        issuer: `${ISSUER}/`,
        clientId: CLIENT_ID,
        allowedGroups: [],
        signup: { mode: "open", allow: new Set() },
        store: db.store,
        fetch: provider.fetch,
        now: () => NOW,
        ...overrides,
      }),
    });
    apps.push(app);
    return app;
  }

  let counter = 0;
  /** A sign-in as the provider would end it: a code whose ID token has these claims. */
  async function signIn(
    app: FastifyInstance,
    claims: Record<string, unknown>,
    options: { nonce?: string; kid?: string; redirectUri?: string } = {},
  ) {
    counter += 1;
    const nonce = `nonce-${"n".repeat(16)}-${counter}`;
    const code = `code-${counter}`;
    provider.codes.set(code, idToken({ nonce, ...claims }, options.kid));
    return app.inject({
      method: "POST",
      url: "/v1/auth/oidc",
      payload: {
        code,
        codeVerifier: "v".repeat(43),
        redirectUri: options.redirectUri ?? "https://factory.example.test/path/",
        nonce: options.nonce ?? nonce,
      },
    });
  }

  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    for (const app of apps) await app.close();
    await db.cleanup();
  });

  it("tells the page where to send people", async () => {
    const app = await appWith();
    const response = await app.inject({ method: "GET", url: "/v1/auth/oidc" });
    expect(response.json()).toEqual({
      authorizationEndpoint: `${ISSUER}/v1/authorize`,
      clientId: CLIENT_ID,
      scope: "openid profile email",
    });
  });

  it("trades the code for a factory token, as the person the ID token names", async () => {
    const app = await appWith();
    const response = await signIn(app, { email: "Ada@Example.test", name: "Ada L" });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ token: string; login: string }>();
    expect(body.login).toBe("ada@example.test");
    expect(body.token.startsWith("af_")).toBe(true);

    const me = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(me.json<{ user: { displayName: string } }>().user.displayName).toBe("Ada L");
    expect(Object.fromEntries(provider.tokenRequests.at(-1)!)).toMatchObject({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code_verifier: "v".repeat(43),
      redirect_uri: "https://factory.example.test/path/",
    });

    // The same person next time, found by email.
    const again = await signIn(app, { preferred_username: "ada@example.test" });
    expect(again.json<{ user: { id: string } }>().user.id).toBe(
      response.json<{ user: { id: string } }>().user.id,
    );
  });

  it("refuses tokens that are not for this sign-in", async () => {
    const app = await appWith();
    const message = (response: { json: <T>() => T }) =>
      response.json<{ error: { message: string } }>().error.message;

    const wrongNonce = await signIn(app, { email: "a@example.test" }, { nonce: "x".repeat(20) });
    expect(wrongNonce.statusCode).toBe(401);
    expect(message(wrongNonce)).toContain("nonce");

    const otherApp = await signIn(app, { email: "a@example.test", aud: "another-app" });
    expect(message(otherApp)).toContain("another-app");

    const otherIssuer = await signIn(app, { email: "a@example.test", iss: "https://evil.test" });
    expect(message(otherIssuer)).toContain("evil.test");

    const expired = await signIn(app, { email: "a@example.test", exp: NOW / 1000 - 3600 });
    expect(message(expired)).toContain("expired");

    const unknownKey = await signIn(app, { email: "a@example.test" }, { kid: "key-2" });
    expect(message(unknownKey)).toContain("unknown key");

    const badCode = await app.inject({
      method: "POST",
      url: "/v1/auth/oidc",
      payload: {
        code: "never-issued",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://factory.example.test/path/",
        nonce: "n".repeat(20),
      },
    });
    expect(badCode.statusCode).toBe(401);
    expect(message(badCode)).toContain("The authorization code is invalid.");
  });

  it("refuses a forged signature", async () => {
    const app = await appWith();
    counter += 1;
    const nonce = "n".repeat(20);
    const [head, , signature] = idToken({ nonce, email: "a@example.test" }).split(".");
    const forged = Buffer.from(
      JSON.stringify({
        iss: ISSUER,
        aud: CLIENT_ID,
        exp: NOW / 1000 + 60,
        nonce,
        email: "admin@example.test",
      }),
    ).toString("base64url");
    provider.codes.set("forged", `${head}.${forged}.${signature}`);
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/oidc",
      payload: {
        code: "forged",
        codeVerifier: "v".repeat(43),
        redirectUri: "https://factory.example.test/path/",
        nonce,
      },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { message: string } }>().error.message).toContain("signature");
  });

  it("lets in only the allowed groups, or the allow list", async () => {
    const grouped = await appWith({ allowedGroups: ["Factory-Users"] });
    expect(
      (await grouped.inject({ method: "GET", url: "/v1/auth/oidc" })).json<{ scope: string }>()
        .scope,
    ).toBe("openid profile email groups");
    expect(
      (await signIn(grouped, { email: "in@example.test", groups: ["factory-users"] })).statusCode,
    ).toBe(200);
    expect(
      (await signIn(grouped, { email: "out@example.test", groups: ["others"] })).statusCode,
    ).toBe(403);

    const listed = await appWith({
      signup: { mode: "allowlist", allow: parseAllowList(" Listed@example.test, ") },
    });
    expect((await signIn(listed, { email: "listed@example.test" })).statusCode).toBe(200);
    expect((await signIn(listed, { email: "stranger@example.test" })).statusCode).toBe(403);
    // Someone the factory already knows may come back.
    expect((await signIn(listed, { email: "ada@example.test" })).statusCode).toBe(200);
  });

  it("signs in through the address of the site around it, and through no other", async () => {
    const redirectUri = "https://factory.example.test/login/callback";
    const app = await appWith({ redirectUri });
    const config = await app.inject({ method: "GET", url: "/v1/auth/oidc" });
    expect(config.json()).toMatchObject({ clientId: CLIENT_ID, redirectUri });
    const elsewhere = await signIn(app, { email: "root@example.test" });
    expect(elsewhere.statusCode).toBe(400);
    expect(elsewhere.json()).toMatchObject({ error: { code: "invalid_request" } });
    const response = await signIn(app, { email: "root@example.test" }, { redirectUri });
    expect(response.statusCode).toBe(200);
    expect(provider.tokenRequests.at(-1)?.get("redirect_uri")).toBe(redirectUri);
    // It counts as signing in oneself, which the analyst asks for.
    const { token } = response.json<{ token: string }>();
    expect(await db.store.findUserByTokenHash(hashToken(token))).toMatchObject({ signedIn: true });
  });

  it("trusts no answers from a host that is not the provider's own", async () => {
    const app = await appWith({
      redirectUri: "https://factory.example.test/",
      fetch: async () =>
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: "https://elsewhere.example.test/v1/authorize",
          token_endpoint: `${ISSUER}/v1/token`,
          jwks_uri: `${ISSUER}/v1/keys`,
        }),
    });
    const config = await app.inject({ method: "GET", url: "/v1/auth/oidc" });
    expect(config.statusCode).toBe(502);
  });

  it("is not there unless it is configured", async () => {
    const plain = await buildApp({ store: db.store, auth: createTokenAuth(db.store) });
    apps.push(plain);
    expect((await plain.inject({ method: "GET", url: "/v1/auth/oidc" })).statusCode).toBe(404);
  });
});

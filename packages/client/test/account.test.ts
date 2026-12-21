import { expect, it, vi } from "vitest";
import { createAccountClient, createClient } from "../src";
import { createAccountClient as browserAccount } from "../src/browser";

const options = { baseUrl: "https://factory.example/api/", token: "factory-token" };
const input = {
  code: "test-code",
  codeVerifier: "v".repeat(43),
  nonce: "n".repeat(16),
  redirectUri: "https://factory.example/",
};

it("uses the current factory session for both Analyst requests and only returns public fields", async () => {
  const config = {
    authorizationEndpoint: "https://identity.example/authorize",
    clientId: "factory",
    scope: "openid",
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ...config, secret: "hidden" }))
    .mockResolvedValueOnce(Response.json({ ok: true, token: "hidden" }));
  const account = browserAccount({ ...options, fetch });
  const { signal } = new AbortController();
  await expect(account.analystConfig(signal)).resolves.toEqual(config);
  await expect(account.connectAnalyst(input, signal)).resolves.toEqual({ ok: true });
  expect(fetch.mock.calls[0]![1]?.signal).toBe(signal);
  expect(fetch.mock.calls[1]![1]?.signal).toBe(signal);
  const url = "https://factory.example/api/v1/me/codebase-analyst";
  const headers = { authorization: "Bearer factory-token" };
  expect(fetch.mock.calls).toMatchObject([
    [url, { method: "GET", headers }],
    [url, { method: "POST", headers, body: JSON.stringify(input) }],
  ]);
});

it("reports an expired session and rejects a sign-in response during Analyst connection", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({ error: { code: "unauthorized", message: "Sign in." } }, { status: 401 }),
    )
    .mockResolvedValueOnce(Response.json({ token: "wrong-response" }));
  const account = createAccountClient({ ...options, fetch });
  await expect(account.analystConfig()).rejects.toMatchObject({ status: 401 });
  await expect(account.connectAnalyst(input)).rejects.toMatchObject({ code: "invalid_response" });
});

it("accepts existing profiles and shows only the Analyst connection status when available", async () => {
  const user = { id: "1", displayName: "A", email: "a@example.com", isAdmin: false };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ user }))
    .mockResolvedValueOnce(Response.json({ user, analyst: { connected: false, token: "hidden" } }));
  const client = createClient({ ...options, fetch });
  expect((await client.me()).analyst).toBeUndefined();
  expect((await client.me()).analyst).toEqual({ connected: false });
});

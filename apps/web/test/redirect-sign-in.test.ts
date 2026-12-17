import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function tab() {
  const saved = new Map<string, string>();
  const replaceState = vi.fn();
  const assign = vi.fn<(url: string) => void>();
  const page = new URL("https://example.test/factory/?keep=1#token");
  vi.stubGlobal("document", { baseURI: page.href });
  vi.stubGlobal("window", { location: Object.assign(page, { assign }), history: { replaceState } });
  vi.stubGlobal("sessionStorage", {
    setItem: (key: string, value: string) => saved.set(key, value),
    getItem: (key: string) => saved.get(key),
    removeItem: (key: string) => saved.delete(key),
  });
  return { page, assign, replaceState };
}

it("binds a provider return to this tab’s verifier and consumes it exactly once", async () => {
  const { page, assign, replaceState } = tab();
  const { startRedirectSignIn } = await import("../src/lib/redirect-sign-in");
  await startRedirectSignIn("oidc", {
    clientId: "factory",
    scope: "openid",
    authorizationEndpoint: "https://auth.example/authorize?tenant=a",
  });
  const sent = new URL(assign.mock.calls[0]![0]).searchParams;
  expect(Object.fromEntries(sent)).toMatchObject({
    tenant: "a",
    client_id: "factory",
    scope: "openid",
    redirect_uri: "https://example.test/factory/",
    code_challenge_method: "S256",
    response_type: "code",
  });

  page.search = new URLSearchParams({
    code: "abc",
    state: sent.get("state")!,
    session_state: "opaque",
    keep: "1",
  }).toString();
  vi.resetModules();
  const { redirectCallback } = await import("../src/lib/redirect-sign-in");
  expect(redirectCallback).toMatchObject({
    provider: "oidc",
    code: "abc",
    nonce: sent.get("nonce"),
    redirectUri: sent.get("redirect_uri"),
  });
  if (!redirectCallback || "error" in redirectCallback) throw new Error("missing callback");
  expect(createHash("sha256").update(redirectCallback.codeVerifier).digest("base64url")).toBe(
    sent.get("code_challenge"),
  );
  expect(replaceState).toHaveBeenCalledWith(
    undefined,
    "",
    "https://example.test/factory/?keep=1#token",
  );

  vi.resetModules();
  expect((await import("../src/lib/redirect-sign-in")).redirectCallback).toMatchObject({
    error: "That sign-in was not started from this tab. Sign in again.",
  });
});

it("does not display an unsolicited provider error from an untrusted link", async () => {
  const { page, replaceState } = tab();
  page.search = "?error=denied&error_description=spoofed&state=fake";
  const { redirectCallback } = await import("../src/lib/redirect-sign-in");
  expect(redirectCallback).toMatchObject({
    error: "That sign-in was not started from this tab. Sign in again.",
  });
  expect(replaceState).toHaveBeenCalledWith(undefined, "", "https://example.test/factory/#token");
});

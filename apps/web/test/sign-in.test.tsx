// @vitest-environment jsdom
import { StrictMode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import "./dom";

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.resetModules();
});

const oidc = {
  authorizationEndpoint: "https://auth.example/authorize",
  clientId: "factory",
  scope: "openid",
};
const gitlab = { url: "https://gitlab.example", clientId: "factory", scope: "api" };

it.each(["oidc", "gitlab"] as const)(
  "exchanges the %s callback once under Strict Mode and verifies the identity",
  async (provider) => {
    const pending = {
      provider,
      state: "abc",
      verifier: "v".repeat(64),
      nonce: "n".repeat(24),
      redirectUri: location.href,
    };
    sessionStorage.setItem("af.redirect-sign-in", JSON.stringify(pending));
    history.replaceState(null, "", "/?code=temporary&state=abc");
    const route = provider === "oidc" ? "/v1/auth/oidc" : "/v1/auth/gitlab/oauth";
    const account = { id: "123", email: "user@example.org", displayName: "Pat", isAdmin: false };
    const api = vi.fn<typeof fetch>(async (url, options) => {
      if (url === "/v1/me") return Response.json({ user: account });
      if (url !== route) return new Response(null, { status: 404 });
      if (options?.method === "POST")
        return Response.json({ token: "af_test", login: "pat", user: account });
      return Response.json(provider === "oidc" ? oidc : gitlab);
    });
    vi.stubGlobal("fetch", api);
    const { SignIn } = await import("../src/pages/sign-in");
    const onToken = vi.fn();
    render(
      <StrictMode>
        <SignIn onToken={onToken} />
      </StrictMode>,
    );
    await waitFor(() => expect(onToken).toHaveBeenCalledExactlyOnceWith("af_test"));
    const exchanges = api.mock.calls.filter(([, options]) => options?.method === "POST");
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]?.[0]).toBe(route);
    const body = exchanges[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected a JSON token exchange");
    expect(JSON.parse(body)).toMatchObject({
      code: "temporary",
      codeVerifier: pending.verifier,
      redirectUri: pending.redirectUri,
      nonce: pending.nonce,
    });
    const identity = api.mock.calls.find(([url]) => url === "/v1/me");
    expect(identity?.[1]?.headers).toMatchObject({ authorization: "Bearer af_test" });
    expect(location.search).toBe("");
    expect(sessionStorage.getItem("af.redirect-sign-in")).toBeNull();
  },
);

it("keeps manual token login available after a mismatched provider return", async () => {
  history.replaceState(null, "", "/?error=access_denied&error_description=spoofed&state=wrong");
  const api = vi.fn<typeof fetch>(async (url) =>
    url === "/v1/auth/oidc" ? Response.json(oidc) : new Response(null, { status: 401 }),
  );
  vi.stubGlobal("fetch", api);
  const { SignIn } = await import("../src/pages/sign-in");
  const onToken = vi.fn();
  render(<SignIn onToken={onToken} />);
  expect((await screen.findByRole("alert")).textContent).toContain("not started from this tab");
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Use an API or GitLab token" }));
  expect(screen.getByLabelText("API token")).toBe(document.activeElement);
  expect(api).toHaveBeenCalledOnce();
  expect(onToken).not.toHaveBeenCalled();
});

it("never uses an Analyst callback as a GitLab or primary sign-in", async () => {
  sessionStorage.setItem(
    "af.redirect-sign-in",
    JSON.stringify({
      provider: "analyst",
      state: "abc",
      userId: "pat",
      redirectUri: location.href,
      verifier: "v".repeat(64),
      nonce: "n".repeat(24),
    }),
  );
  history.replaceState(null, "", "/?code=temporary&state=abc");
  const api = vi.fn<typeof fetch>(async (url) =>
    url === "/v1/auth/gitlab/oauth" ? Response.json(gitlab) : new Response(null, { status: 404 }),
  );
  vi.stubGlobal("fetch", api);
  const { SignIn } = await import("../src/pages/sign-in");
  const onToken = vi.fn();
  render(<SignIn onToken={onToken} />);
  await screen.findByText(/Sign in to Boxes first/);
  await screen.findByRole("button", { name: "Sign in with GitLab" });
  expect(api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  expect(onToken).not.toHaveBeenCalled();
  expect((await import("../src/lib/redirect-sign-in")).takeAnalystCallback()).toBeNull();
});

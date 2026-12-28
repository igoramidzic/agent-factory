// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.example.test/"}
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import "./dom";

/** Signing in with the Okta application of the site around the app. */

afterEach(() => vi.resetModules());

const login = {
  code: "from-okta",
  codeVerifier: "v".repeat(64),
  nonce: "n".repeat(24),
  redirectUri: "https://app.example.test/",
};
const account = { id: "pat", email: "pat@example.org", displayName: "Pat", isAdmin: false };

async function open({ redirectUri = login.redirectUri, left = false } = {}) {
  const api = vi.fn<typeof fetch>(async (url, options) => {
    if (url === "/v1/me") return Response.json({ user: account });
    if (url !== "/v1/auth/oidc") return new Response(null, { status: 404 });
    if (options?.method === "POST")
      return Response.json({ token: "af_test", login: "pat", user: account });
    return Response.json({
      authorizationEndpoint: "https://auth.example/authorize",
      clientId: "root-client",
      scope: "openid email",
      redirectUri,
    });
  });
  vi.stubGlobal("fetch", api);
  const auth = await import("../src/lib/redirect-sign-in");
  const silent = vi.spyOn(auth, "requestSilentCodeAtRoot").mockRejectedValue(new Error("no"));
  const popup = vi.spyOn(auth, "requestCodeAtRoot").mockResolvedValue(login);
  const leave = vi.spyOn(auth, "startRedirectSignIn").mockResolvedValue();
  const onToken = vi.fn();
  const { SignIn } = await import("../src/pages/sign-in");
  const show = () =>
    render(
      <StrictMode>
        <SignIn onToken={onToken} left={left} />
      </StrictMode>,
    );
  const button = () => screen.findByRole("button", { name: "Sign in" });
  return { auth, silent, popup, leave, onToken, show, button, api, user: userEvent.setup() };
}

it("signs in without a click for someone who has a session at the site around it", async () => {
  const { silent, popup, leave, onToken, show, api } = await open();
  silent.mockResolvedValue(login);
  show();
  await waitFor(() => expect(onToken).toHaveBeenCalledWith("af_test"));
  const body = api.mock.calls.find(([, options]) => options?.method === "POST")?.[1]?.body;
  expect(JSON.parse(body as string)).toEqual(login);
  expect(popup).not.toHaveBeenCalled();
  // The page never goes to an address that belongs to the other site.
  expect(leave).not.toHaveBeenCalled();
});

it("waits for a click when there is no session, and says nothing went wrong", async () => {
  const { popup, onToken, show, button, user } = await open();
  show();
  const signIn = await button();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(popup).not.toHaveBeenCalled();
  await user.click(signIn);
  await waitFor(() => expect(onToken).toHaveBeenCalledWith("af_test"));
  expect(popup).toHaveBeenCalledExactlyOnceWith(
    login.redirectUri,
    expect.any(Function),
    expect.any(AbortSignal),
  );
});

it("tells why the window gave no sign-in, and lets them try again", async () => {
  const { auth, popup, onToken, show, button, user } = await open();
  popup
    .mockRejectedValueOnce(new auth.PopupBlockedError())
    .mockRejectedValueOnce(new auth.ProviderRefusedError("Not assigned to this app."))
    .mockRejectedValueOnce(new Error("closed"));
  show();
  for (const problem of [/Allow popups/, /Not assigned to this app\./, /Try again\./]) {
    await user.click(await button());
    expect((await screen.findByText(problem)).closest("[role=alert]")).toBeTruthy();
  }
  await user.click(await button());
  await waitFor(() => expect(onToken).toHaveBeenCalledWith("af_test"));
});

it("stays signed out until they ask, after they signed out", async () => {
  const { silent, show, button } = await open({ left: true });
  show();
  await button();
  expect(silent).not.toHaveBeenCalled();
});

it("names the right address when it is opened at another one", async () => {
  const { silent, popup, show } = await open({ redirectUri: "https://other.example.test/" });
  show();
  await screen.findByText(/Open Boxes at https:\/\/other\.example\.test/);
  expect(silent).not.toHaveBeenCalled();
  expect(popup).not.toHaveBeenCalled();
});

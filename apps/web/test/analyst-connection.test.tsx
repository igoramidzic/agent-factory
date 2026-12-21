// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.example.test/"}
import { webcrypto } from "node:crypto";
import { oidcLoginRequestSchema } from "@af/core/api-contract";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import "./dom";

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.resetModules();
});

const pending = {
  provider: "analyst",
  state: "abc",
  userId: "pat",
  redirectUri: location.href,
  verifier: "v".repeat(64),
  nonce: "n".repeat(24),
};
const route = "/v1/me/codebase-analyst";
const pendingLogin = {
  code: "silent-code",
  codeVerifier: pending.verifier,
  redirectUri: location.origin + "/",
  nonce: pending.nonce,
};

function deferredLogin() {
  let resolve!: (login: typeof pendingLogin) => void;
  const promise = new Promise<typeof pendingLogin>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function setup({
  userId = "pat",
  status = 200,
  mismatch = false,
  root = false,
  connected = false,
  silent = Promise.resolve<typeof pendingLogin | null>(null),
  callback = "?code=temporary&state=abc",
} = {}) {
  const api = vi.fn<typeof fetch>(async (url, options) => {
    switch ((url instanceof Request ? url.url : url.toString()).split("?")[0]) {
      case "/v1/me":
        return Response.json({
          user: { id: userId, displayName: "Pat", email: "pat@example.org", isAdmin: false },
          analyst: { connected, ...(root && { rootRedirectUri: location.origin + "/" }) },
        });
      case route:
        if (root && options?.method === "GET")
          return Response.json({
            clientId: "root-spa",
            scope: "openid email",
            authorizationEndpoint: "https://issuer.example.test/v1/authorize",
          });
        if (mismatch)
          return Response.json(
            { error: { code: "analyst_identity", message: "private details" } },
            { status: 403 },
          );
        if (options?.method === "POST" && status === 200) return Response.json({ ok: true });
        return new Response("private details", { status: 403 });
      case "/v1/tasks/stream":
        return new Response('data: {"kind":"sync"}\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
      case "/v1/tasks":
        return Response.json({ tasks: [] });
      case "/v1/catalog":
        return Response.json({ tlas: [] });
      default:
        return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal("fetch", api);
  localStorage.setItem("agent-factory.token", "af_verified");
  if (callback) sessionStorage.setItem("af.redirect-sign-in", JSON.stringify(pending));
  history.replaceState(null, "", "/" + callback);
  const auth = await import("../src/lib/redirect-sign-in");
  const attempt = vi.spyOn(auth, "requestSilentAnalystCodeAtRoot").mockImplementation(async () => {
    const input = await silent;
    if (!input) throw new Error("private provider message");
    return input;
  });
  const { App } = await import("../src/App");
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  const user = userEvent.setup();
  const account = await screen.findByRole("button", { name: "Account" });
  expect(location.search).toBe("");
  expect(localStorage.getItem("agent-factory.token")).toBe("af_verified");
  expect(sessionStorage.getItem("af.redirect-sign-in")).toBeNull();
  const exchanges = api.mock.calls.filter(([, options]) => options?.method === "POST");
  return { user, account, exchanges, api, attempt };
}

it("connects once with the existing factory session, then offers reconnection", async () => {
  const { user, account, api, exchanges, attempt } = await setup();
  expect(attempt).not.toHaveBeenCalled();
  await screen.findByText("Codebase Analyst connected.");
  expect(exchanges).toHaveLength(1);
  const [url, request] = exchanges[0]!;
  expect(url).toBe(route);
  expect(request?.headers).toMatchObject({ authorization: "Bearer af_verified" });
  if (typeof request?.body !== "string") throw new Error("Missing request body");
  expect(JSON.parse(request.body)).toEqual({
    code: "temporary",
    nonce: pending.nonce,
    codeVerifier: pending.verifier,
    redirectUri: pending.redirectUri,
  });
  await user.click(account);
  await user.click(screen.getByRole("menuitem", { name: "Reconnect Codebase Analyst" }));
  await screen.findByText(/Couldn’t start the Codebase Analyst connection/);
  const config = api.mock.calls.find(
    ([path, request]) => path === route && request?.method === "GET",
  );
  expect(config?.[1]?.headers).toMatchObject({ authorization: "Bearer af_verified" });
  expect(screen.queryByText(/private details/)).toBeNull();
});

it.each([
  { userId: "someone-else", expected: 0 },
  { callback: "?code=temporary&state=wrong", expected: 0 },
  { callback: "?error=access_denied&state=abc&error_description=private", expected: 0 },
  { status: 403, expected: 1 },
])("keeps the signed-in account on Analyst rejection (%o)", async ({ expected, ...options }) => {
  const warn = vi.spyOn(toast, "error").mockReturnValue("warning");
  const { user, account, exchanges } = await setup(options);
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "Couldn’t connect Codebase Analyst. Try again from Account.",
  );
  expect(exchanges).toHaveLength(expected);
  expect(screen.queryByText(/private/)).toBeNull();
  await user.click(account);
  screen.getByRole("menuitem", { name: "Connect Codebase Analyst" });
  screen.getByRole("menuitem", { name: "Sign out" });
});

it("explains a verified email mismatch without showing upstream details", async () => {
  const warn = vi.spyOn(toast, "error").mockReturnValue("warning");
  const { exchanges } = await setup({ mismatch: true });
  expect(exchanges).toHaveLength(1);
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "Connect with the verified company email for your GitLab account.",
  );
});

it("uses the existing root registration and updates Account without losing the unsent message", async () => {
  const { user, account, api } = await setup({ root: true, callback: "" });
  const close = vi.fn();
  const popup = { closed: false, close, location: { replace: vi.fn<(url: string) => void>() } };
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const composer = await screen.findByRole("textbox", { name: "Message" });
  await user.type(composer, "Check consumers");
  await user.click(account);
  await user.click(screen.getByRole("menuitem", { name: "Connect Codebase Analyst" }));
  await vi.waitFor(() => expect(popup.location.replace).toHaveBeenCalledOnce());
  const params = new URL(popup.location.replace.mock.calls[0]![0]).searchParams;
  window.dispatchEvent(
    Object.assign(new Event("message"), {
      origin: "https://issuer.example.test",
      source: popup,
      data: { state: params.get("state"), code: "one-time" },
    }),
  );
  await screen.findByText("Codebase Analyst connected.");
  expect(close).toHaveBeenCalledOnce();
  const requests = api.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(requests).toHaveLength(1);
  const body = requests[0]![1]?.body;
  if (typeof body !== "string") throw new Error("Missing Analyst request");
  const { codeVerifier, ...login } = oidcLoginRequestSchema.strict().parse(JSON.parse(body));
  expect(codeVerifier).toHaveLength(64);
  expect(login).toEqual({
    code: "one-time",
    nonce: params.get("nonce"),
    redirectUri: location.origin + "/",
  });
  expect(sessionStorage.getItem("af.redirect-sign-in")).toBeNull();
  expect((composer as HTMLTextAreaElement).value).toBe("Check consumers");
  await user.click(account);
  expect(screen.queryByRole("menuitem", { name: /Codebase Analyst/ })).toBeNull();
});

it("handles blocked popups locally and lets the user retry", async () => {
  const { user, account, api } = await setup({ root: true, callback: "" });
  vi.spyOn(window, "open").mockReturnValue(null);
  await user.click(account);
  await user.click(screen.getByRole("menuitem", { name: "Connect Codebase Analyst" }));
  await screen.findByText(/Allow popups/);
  expect(api.mock.calls.some(([url]) => url === route)).toBe(false);
  await user.click(account);
  expect(
    screen
      .getByRole("menuitem", { name: "Connect Codebase Analyst" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
});

it("ignores stale full-page callbacks when a deployment switches to root sign-in", async () => {
  const { exchanges } = await setup({ root: true });
  expect(exchanges).toHaveLength(0);
  await screen.findByText(/Couldn’t connect Codebase Analyst/);
});

it("opens chat during a single silent attempt, keeping both connection actions hidden on success", async () => {
  const pending = deferredLogin();
  const popup = vi.spyOn(window, "open");
  const error = vi.spyOn(toast, "error");
  const success = vi.spyOn(toast, "success");
  const { user, account, api, attempt } = await setup({
    root: true,
    callback: "",
    silent: pending.promise,
  });
  await user.click(account);
  screen.getByRole("menuitem", { name: "Sign out" });
  expect(attempt).toHaveBeenCalledOnce();
  expect(attempt.mock.calls[0]![0]).toBe(location.origin + "/");
  expect(screen.queryByRole("menuitem", { name: /Codebase Analyst/ })).toBeNull();
  await act(async () => pending.resolve(pendingLogin));
  const exchanges = api.mock.calls.filter(
    ([url, options]) => url === route && options?.method === "POST",
  );
  expect(exchanges).toHaveLength(1);
  expect(exchanges[0]![1]?.body).toBe(JSON.stringify(pendingLogin));
  expect(attempt).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menuitem", { name: /Codebase Analyst/ })).toBeNull();
  expect(error).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
  expect(popup).not.toHaveBeenCalled();
});

it("skips silent sign-in and hides connection actions when the root session already has a grant", async () => {
  const { user, account, attempt } = await setup({ root: true, callback: "", connected: true });
  await user.click(account);
  expect(screen.queryByRole("menuitem", { name: /Codebase Analyst/ })).toBeNull();
  expect(attempt).not.toHaveBeenCalled();
});

it("quietly offers Connect if the server rejects the silent grant", async () => {
  const warn = vi.spyOn(toast, "error");
  const { user, account, attempt } = await setup({
    root: true,
    callback: "",
    mismatch: true,
    silent: Promise.resolve(pendingLogin),
  });
  await user.click(account);
  await screen.findByRole("menuitem", { name: "Connect Codebase Analyst" });
  expect(warn).not.toHaveBeenCalled();
  expect(attempt).toHaveBeenCalledOnce();
  expect(localStorage.getItem("agent-factory.token")).toBe("af_verified");
});

it("cancels silent authorization when signing out and ignores late replies", async () => {
  const pending = deferredLogin();
  const { user, account, api, attempt } = await setup({
    root: true,
    callback: "",
    silent: pending.promise,
  });
  await user.click(account);
  await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
  expect(attempt.mock.calls[0]![2].aborted).toBe(true);
  await act(async () => pending.resolve(pendingLogin));
  expect(api.mock.calls.some(([url]) => url === route)).toBe(false);
});

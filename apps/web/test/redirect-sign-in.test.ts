import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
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
  if (!redirectCallback || !("codeVerifier" in redirectCallback))
    throw new Error("missing callback");
  expect(createHash("sha256").update(redirectCallback.codeVerifier).digest("base64url")).toBe(
    sent.get("code_challenge"),
  );
  expect(replaceState).toHaveBeenCalledWith(
    undefined,
    "",
    // The token box is not reopened on the way back.
    "https://example.test/factory/?keep=1",
  );

  vi.resetModules();
  expect((await import("../src/lib/redirect-sign-in")).redirectCallback).toMatchObject({
    error: "That sign-in was not started from this tab. Sign in again.",
  });
});

it("returns to the shared chat it started from after signing in", async () => {
  const { page, assign, replaceState } = tab();
  page.href = "https://example.test/factory/s/a-link";
  const { startRedirectSignIn } = await import("../src/lib/redirect-sign-in");
  await startRedirectSignIn("oidc", {
    clientId: "factory",
    scope: "openid",
    authorizationEndpoint: "https://auth.example/authorize",
  });
  const sent = new URL(assign.mock.calls[0]![0]).searchParams;
  // The provider only knows the app's own address.
  expect(sent.get("redirect_uri")).toBe("https://example.test/factory/");
  page.href = sent.get("redirect_uri")! + "?code=abc&state=" + sent.get("state");
  vi.resetModules();
  const { redirectCallback } = await import("../src/lib/redirect-sign-in");
  expect(redirectCallback).toMatchObject({ provider: "oidc", code: "abc" });
  expect(replaceState).toHaveBeenCalledWith(undefined, "", "https://example.test/factory/s/a-link");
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

it("binds Codebase Analyst to the initiating account and restores its chat under a path prefix", async () => {
  const { page, assign, replaceState } = tab();
  page.href = "https://example.test/factory/c/123?panel=requests#file";
  const { startRedirectSignIn } = await import("../src/lib/redirect-sign-in");
  await startRedirectSignIn(
    "analyst",
    {
      clientId: "analyst",
      scope: "openid",
      authorizationEndpoint: "https://auth.example/authorize",
    },
    "pat",
  );
  const sent = new URL(assign.mock.calls[0]![0]).searchParams;
  expect(sent.get("redirect_uri")).toBe("https://example.test/factory/");
  expect(sent.get("code_challenge_method")).toBe("S256");
  page.href = sent.get("redirect_uri")! + "?code=abc&state=" + sent.get("state");
  vi.resetModules();
  const { takeConnectionCallback } = await import("../src/lib/redirect-sign-in");
  const callback = takeConnectionCallback();
  expect(callback).toMatchObject({
    userId: "pat",
    input: { code: "abc", nonce: sent.get("nonce"), redirectUri: sent.get("redirect_uri") },
  });
  expect(createHash("sha256").update(callback!.input!.codeVerifier).digest("base64url")).toBe(
    sent.get("code_challenge"),
  );
  expect(takeConnectionCallback()).toBeNull();
  expect(replaceState).toHaveBeenCalledWith(
    undefined,
    "",
    "https://example.test/factory/c/123?panel=requests#file",
  );
});

it("comes back from GitLab to the chat that asked for it, and lets it go on once", async () => {
  const { page, assign } = tab();
  page.href = "https://example.test/factory/c/123";
  const { gitlabTarget, startRedirectSignIn } = await import("../src/lib/redirect-sign-in");
  const target = gitlabTarget({ url: "https://gitlab.example", clientId: "app", scope: "api" });
  await startRedirectSignIn("gitlab-plugin", target, "pat", "123");
  const sent = new URL(assign.mock.calls[0]![0]);
  expect(sent.origin + sent.pathname).toBe("https://gitlab.example/oauth/authorize");
  page.href = sent.searchParams.get("redirect_uri")!;
  page.search = "?code=abc&state=" + sent.searchParams.get("state");
  vi.resetModules();
  const back = await import("../src/lib/redirect-sign-in");
  // It never signs anyone in.
  expect(back.redirectCallback).toEqual({ provider: "gitlab-plugin" });
  expect(back.takeConnectionCallback()).toMatchObject({
    to: "gitlab-plugin",
    userId: "pat",
    chat: "123",
    input: { code: "abc" },
  });
  back.resumeChat("123");
  expect(back.takeResumed("456")).toBe(false);
  expect(back.takeResumed("123")).toBe(true);
  expect(back.takeResumed("123")).toBe(false);
});

it.each(["//another.example/redirect", "/another-app/login"])(
  "refuses an Analyst return path outside the app (%s)",
  async (returnTo) => {
    const { page, replaceState } = tab();
    sessionStorage.setItem(
      "af.redirect-sign-in",
      JSON.stringify({
        provider: "analyst",
        state: "abc",
        userId: "pat",
        returnTo,
      }),
    );
    page.search = "?code=temporary&state=abc";
    await import("../src/lib/redirect-sign-in");
    expect(replaceState).toHaveBeenCalledWith(undefined, "", "https://example.test/factory/#token");
  },
);

const root = "https://example.test/";
const config = {
  clientId: "root-client",
  scope: "openid email",
  authorizationEndpoint: "https://auth.example/oauth2/default/v1/authorize",
};

async function popupTab() {
  const tabState = tab();
  const popup = {
    closed: false,
    close: vi.fn(),
    location: { replace: vi.fn<(url: string) => void>() },
  };
  const open = vi.fn((): typeof popup | null => popup);
  vi.stubGlobal("window", Object.assign(new EventTarget(), window, { open }));
  const controller = new AbortController();
  const { requestCodeAtRoot, PopupBlockedError } = await import("../src/lib/redirect-sign-in");
  const load = vi.fn(async () => config);
  const connect = (uri = root) => requestCodeAtRoot(uri, load, controller.signal);
  async function sent() {
    await vi.waitFor(() => expect(popup.location.replace).toHaveBeenCalledOnce(), { interval: 5 });
    return new URL(popup.location.replace.mock.calls[0]![0]);
  }
  function message(data: unknown, origin = "https://auth.example", source: unknown = popup) {
    window.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }));
  }
  return {
    ...tabState,
    connect,
    load,
    popup,
    controller,
    open,
    sent,
    message,
    PopupBlockedError,
  };
}

it.each([root, "https://example.test", root + "login/callback"])(
  "uses the exact registered address %s with PKCE and a trusted Okta popup",
  async (uri) => {
    const { connect, popup, load, open, sent, message, assign, replaceState, controller } =
      await popupTab();
    sessionStorage.setItem("af.redirect-sign-in", "existing");
    const pending = connect(uri);
    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledBefore(load);
    const url = await sent();
    const params = url.searchParams;
    const state = params.get("state");
    expect(url.origin + url.pathname).toBe(config.authorizationEndpoint);
    expect(Object.fromEntries(params)).toMatchObject({
      client_id: config.clientId,
      scope: config.scope,
      response_type: "code",
      response_mode: "okta_post_message",
      display: "popup",
      redirect_uri: uri,
      code_challenge_method: "S256",
    });
    expect(state).toHaveLength(32);
    expect(params.get("nonce")).toHaveLength(32);
    expect(params.has("prompt")).toBe(false);
    const wrong = { state, code: "wrong" };
    message(wrong, "https://auth.example.evil.test");
    message(wrong, "https://auth.example", {});
    message({ ...wrong, state: "wrong" });
    message(null);
    message({ state, code: "accepted" });
    const result = await pending;
    expect(result).toMatchObject({
      code: "accepted",
      redirectUri: uri,
      nonce: params.get("nonce"),
    });
    expect(createHash("sha256").update(result.codeVerifier).digest("base64url")).toBe(
      params.get("code_challenge"),
    );
    expect(popup.close).toHaveBeenCalledOnce();
    expect(getEventListeners(window, "message")).toHaveLength(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(assign).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("af.redirect-sign-in")).toBe("existing");
  },
);

it.each([
  "https://other.example/",
  "https://other.example/login/callback",
  "https://example.test.evil.example/login/callback",
  "https://user@example.test/login/callback",
  root + "login/callback?query",
  "login/callback",
  root + "?query",
  root + "#hash",
  "http://example.test/",
])("does not open an unauthorized redirect (%s)", async (uri) => {
  const { connect, open } = await popupTab();
  await expect(connect(uri)).rejects.toThrow("Invalid sign-in redirect URI");
  expect(open).not.toHaveBeenCalled();
});

it("reports a blocked popup before fetching configuration", async () => {
  const { connect, open, load, PopupBlockedError } = await popupTab();
  open.mockReturnValue(null);
  await expect(connect()).rejects.toBeInstanceOf(PopupBlockedError);
  expect(load).not.toHaveBeenCalled();
});

it.each([
  "http://auth.example/authorize",
  "https://user@auth.example/authorize",
  "https://auth.example/#callback",
])("does not navigate to an invalid provider (%s)", async (authorizationEndpoint) => {
  const { connect, load, popup } = await popupTab();
  load.mockResolvedValue({ ...config, authorizationEndpoint });
  await expect(connect()).rejects.toThrow("Cannot open the sign-in");
  expect(popup.location.replace).not.toHaveBeenCalled();
  expect(popup.close).toHaveBeenCalledOnce();
});

it("keeps the provider's own reason apart from the message", async () => {
  const { connect, sent, message } = await popupTab();
  const pending = connect();
  const state = (await sent()).searchParams.get("state");
  message({ state, error: "access_denied", error_description: "Not assigned to this app." });
  await expect(pending).rejects.toMatchObject({
    message: "Sign-in ended.",
    reason: "Not assigned to this app.",
  });
});

it.each([
  { code: "abc", error: "denied", error_description: "private" },
  { code: 123 },
  { code: "" },
])("discards invalid or refused responses without forwarding details (%#)", async (payload) => {
  const { connect, sent, message, popup } = await popupTab();
  const pending = connect();
  const state = (await sent()).searchParams.get("state");
  message({ ...payload, state });
  await expect(pending).rejects.toThrow(/^Sign-in ended\.$/);
  expect(getEventListeners(window, "message")).toHaveLength(0);
  expect(popup.close).toHaveBeenCalledOnce();
});

it.each(["abort", "timeout", "close", "config"])(
  "cleans up while discovery is pending on %s",
  async (cause) => {
    const { connect, load, popup, controller } = await popupTab();
    vi.useFakeTimers();
    load.mockReturnValue(
      cause === "config" ? Promise.reject(new Error("unavailable")) : new Promise(() => {}),
    );
    const pending = connect();
    if (cause === "close") popup.closed = true;
    if (cause === "abort") controller.abort();
    vi.advanceTimersByTime(cause === "timeout" ? 120000 : 500);
    await expect(pending).rejects.toThrow();
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledTimes(popup.closed ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  },
);

it("ends an active popup on sign-out without accepting another reply", async () => {
  const { connect, sent, controller, popup, open } = await popupTab();
  const pending = connect();
  await sent();
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(popup.close).toHaveBeenCalledOnce();
  expect(getEventListeners(window, "message")).toHaveLength(0);
  await expect(connect()).rejects.toThrow();
  expect(open).toHaveBeenCalledOnce();
});

async function silentTab() {
  const shared = await popupTab();
  const frame = Object.assign(new EventTarget(), {
    hidden: false,
    referrerPolicy: "",
    src: "",
    contentWindow: {},
    remove: vi.fn(),
  });
  const append = vi.fn();
  const createElement = vi.fn(() => frame);
  vi.stubGlobal("document", { createElement, body: { append } });
  const { requestSilentCodeAtRoot } = await import("../src/lib/redirect-sign-in");
  const connect = () => requestSilentCodeAtRoot(root, shared.load, shared.controller.signal);
  async function sent() {
    await vi.waitFor(() => expect(frame.src).not.toBe(""), { interval: 5 });
    return new URL(frame.src).searchParams;
  }
  function reply(data: unknown, origin?: string) {
    shared.message(data, origin, frame.contentWindow);
  }
  function checkCleanup() {
    expect(shared.open).not.toHaveBeenCalled();
    expect(frame.remove).toHaveBeenCalledOnce();
    expect(getEventListeners(window, "message")).toHaveLength(0);
    expect(getEventListeners(frame, "error")).toHaveLength(0);
    expect(getEventListeners(shared.controller.signal, "abort")).toHaveLength(0);
  }
  return { ...shared, frame, append, createElement, connect, sent, reply, checkCleanup };
}

it("silently reuses Okta via a hidden, single-use iframe without navigating or persisting a verifier", async () => {
  const {
    connect,
    sent,
    frame,
    createElement,
    append,
    message,
    reply,
    assign,
    replaceState,
    checkCleanup,
  } = await silentTab();
  const pending = connect();
  const params = await sent();
  expect(createElement).toHaveBeenCalledExactlyOnceWith("iframe");
  expect(append).toHaveBeenCalledExactlyOnceWith(frame);
  expect(frame.hidden).toBe(true);
  expect(frame.referrerPolicy).toBe("no-referrer");
  expect(Object.fromEntries(params)).toMatchObject({
    prompt: "none",
    response_type: "code",
    response_mode: "okta_post_message",
    redirect_uri: root,
    code_challenge_method: "S256",
  });
  expect(params.has("display")).toBe(false);
  expect(sessionStorage.getItem("af.redirect-sign-in")).toBeUndefined();
  const state = params.get("state");
  const spoof = { state, code: "spoof" };
  message(spoof);
  message(spoof, "https://auth.example", null);
  reply(spoof, "https://auth.example.evil.test");
  reply({ ...spoof, state: "mismatch" });
  reply({ state, code: "temporary" });
  const result = await pending;
  expect(result).toMatchObject({
    code: "temporary",
    nonce: params.get("nonce"),
    redirectUri: root,
  });
  expect(createHash("sha256").update(result.codeVerifier).digest("base64url")).toBe(
    params.get("code_challenge"),
  );
  expect(assign).not.toHaveBeenCalled();
  expect(replaceState).not.toHaveBeenCalled();
  checkCleanup();
});

it.each(["no-session", "iframe-error", "abort", "timeout"])(
  "removes the silent sign-in frame and listeners on %s",
  async (cause) => {
    const { connect, sent, controller, frame, reply, checkCleanup } = await silentTab();
    vi.useFakeTimers();
    const pending = connect();
    const params = await sent();
    if (cause === "no-session")
      reply({ state: params.get("state"), error: "login_required", error_description: "private" });
    if (cause === "iframe-error") frame.dispatchEvent(new Event("error"));
    if (cause === "abort") controller.abort();
    if (cause === "timeout") vi.advanceTimersByTime(8000);
    await expect(pending).rejects.toThrow(/^Sign-in ended\.$/);
    checkCleanup();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("refuses to accept messages from a frame without a browsing context", async () => {
  const { connect, frame, checkCleanup } = await silentTab();
  Object.defineProperty(frame, "contentWindow", { value: null });
  await expect(connect()).rejects.toThrow("frame unavailable");
  expect(frame.src).toBe("");
  checkCleanup();
});

it("bounds silent discovery even before the frame exists", async () => {
  const { connect, createElement, open, load } = await silentTab();
  vi.useFakeTimers();
  load.mockReturnValue(new Promise(() => {}));
  const pending = connect();
  vi.advanceTimersByTime(8000);
  await expect(pending).rejects.toThrow("Sign-in ended");
  expect(createElement).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

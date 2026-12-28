/**
 * Authorization code flow with PKCE for GitLab and OpenID Connect.
 * A redirect or a trusted Okta window returns a code. The API exchanges it
 * with the initiating tab's verifier for provider tokens.
 *
 * The window is for an app under a path of another site, such as /boxes, whose Okta
 * application only has an address of that site registered. Okta hands the code to this page
 * by web messaging and never loads the address, so the other site does not see it.
 */

import type { GitLabOAuthConfig, OidcConfig, OidcLoginRequest } from "@af/core/api-contract";

const KEY = "af.redirect-sign-in";

export type RedirectProvider = "oidc" | "gitlab";
/** What someone who is signed in already connects to their account. */
export type Connection = "analyst" | "gitlab-plugin";

interface Pending {
  provider: RedirectProvider | Connection;
  userId?: string;
  /** The chat that goes on once they are connected. */
  chat?: string;
  returnTo?: string;
  state: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
}

export type RedirectCallback =
  | ({ provider: RedirectProvider } & OidcLoginRequest)
  | { provider: Connection }
  | { error: string };

// Keep the secondary grant out of the primary sign-in callback and release
// its code and verifier after the first claim, even across Strict Mode mounts.
let pendingConnection: {
  to: Connection;
  userId: string | undefined;
  /** Null: the person or the provider ended it. */
  input: OidcLoginRequest | null;
  chat: string | undefined;
} | null = null;

export function takeConnectionCallback() {
  const callback = pendingConnection;
  pendingConnection = null;
  return callback;
}

/** The chat whose request waited for a connection that is there now. */
let resumed: string | undefined;

export const resumeChat = (id: string) => void (resumed = id);

/** Whether this chat goes on by itself. True once. */
export function takeResumed(id: string): boolean {
  if (resumed !== id) return false;
  resumed = undefined;
  return true;
}

/** The address the provider sends people back to: the app's own, as its <base> names it. */
export function redirectUri(): string {
  const url = new URL(document.baseURI);
  url.search = "";
  url.hash = "";
  return url.href;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random(length: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(length)));
}

async function authorization(target: OidcConfig, redirectUri: string) {
  const verifier = random(48);
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const state = random(24);
  const nonce = random(24);
  const query = new URLSearchParams({
    client_id: target.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: target.scope,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const url = new URL(target.authorizationEndpoint);
  for (const [name, value] of query) url.searchParams.set(name, value);
  return { url, state, nonce, verifier, redirectUri };
}

/** What GitLab's OAuth application is, in the terms of the flow. */
export const gitlabTarget = ({ url, clientId, scope }: GitLabOAuthConfig): OidcConfig => ({
  authorizationEndpoint: `${url}/oauth/authorize`,
  clientId,
  scope,
});

/** Leaves the page for the provider's sign-in. `userId`: who connects the account. */
export async function startRedirectSignIn(
  ...[provider, target, userId, chat]:
    | [provider: RedirectProvider, target: OidcConfig]
    | [provider: Connection, target: OidcConfig, userId: string, chat?: string]
): Promise<void> {
  const { url, ...request } = await authorization(target, redirectUri());
  const pending: Pending = {
    provider,
    ...(userId !== undefined && { userId }),
    ...(chat && { chat }),
    // The sign-in page reads #token itself, so only the app's own pages keep their hash.
    returnTo:
      window.location.pathname +
      window.location.search +
      (userId === undefined ? "" : window.location.hash),
    ...request,
  };
  sessionStorage.setItem(KEY, JSON.stringify(pending));
  window.location.assign(url.href);
}

export class PopupBlockedError extends Error {}
/** The provider answered, but not with a code. */
export class ProviderRefusedError extends Error {
  constructor(
    /** Its own words. */
    readonly reason: string,
  ) {
    super("Sign-in ended.");
  }
}

type RootRequest = [
  rootRedirectUri: string,
  loadConfig: () => Promise<OidcConfig>,
  signal: AbortSignal,
];

/** On a click. Lets the person sign in if the Okta session has expired. */
export function requestCodeAtRoot(...request: RootRequest) {
  return requestRootCode("popup", ...request);
}

/** Never prompt during startup. An unavailable session leaves manual sign-in available. */
export function requestSilentCodeAtRoot(...request: RootRequest) {
  return requestRootCode("silent", ...request);
}

/** Use the root app's registered redirect URI. Only the initiating tab knows the verifier. */
async function requestRootCode(
  mode: "popup" | "silent",
  ...[rootRedirectUri, loadConfig, signal]: RootRequest
): Promise<OidcLoginRequest> {
  signal.throwIfAborted();
  const { origin, protocol } = window.location;
  // Okta answers the origin of this address, whatever its path. The page there is never loaded.
  const path = URL.parse(rootRedirectUri)?.pathname;
  if (protocol !== "https:" || (rootRedirectUri !== origin && rootRedirectUri !== origin + path))
    throw new Error("Invalid sign-in redirect URI.");

  // Keep the user gesture. Opening after discovery or PKCE can trigger popup blockers.
  const popup =
    mode === "popup" ? window.open("about:blank", "_blank", "popup,width=560,height=720") : null;
  if (mode === "popup" && !popup) throw new PopupBlockedError();
  let frame: HTMLIFrameElement | undefined;

  const lifetime = new AbortController();
  const stop = () => lifetime.abort(new Error("Sign-in ended."));
  const stopped = new Promise<never>((_, reject) => {
    lifetime.signal.addEventListener("abort", () => reject(lifetime.signal.reason as Error));
  });
  signal.addEventListener("abort", stop, { signal: lifetime.signal });
  const timeout = setTimeout(stop, popup ? 120_000 : 8_000);
  const watch = popup
    ? setInterval(() => {
        if (popup.closed) stop();
      }, 500)
    : undefined;
  try {
    const prepare = async () => authorization(await loadConfig(), rootRedirectUri);
    const { url, state, verifier, nonce } = await Promise.race([prepare(), stopped]);
    if (popup?.closed || url.protocol !== "https:" || url.username || url.password || url.hash)
      throw new Error("Cannot open the sign-in.");
    url.searchParams.set("response_mode", "okta_post_message");
    if (popup) {
      url.searchParams.set("display", "popup");
    } else {
      url.searchParams.set("prompt", "none");
      frame = document.createElement("iframe");
      frame.hidden = true;
      frame.referrerPolicy = "no-referrer";
      frame.addEventListener("error", stop, { signal: lifetime.signal });
      document.body.append(frame);
    }
    // Capture the WindowProxy of the new frame before navigating it. A missing
    // contentWindow must never match a message with a null source.
    const source = popup ?? frame?.contentWindow;
    if (!source) throw new Error("Sign-in frame unavailable.");
    const response = new Promise<string>((resolve) => {
      window.addEventListener(
        "message",
        (event: MessageEvent<unknown>) => {
          if (event.source !== source || event.origin !== url.origin) return;
          const data = event.data;
          if (!data || typeof data !== "object" || !("state" in data) || data.state !== state)
            return;
          if ("error" in data) {
            const why = "error_description" in data ? data.error_description : data.error;
            lifetime.abort(new ProviderRefusedError(String(why).slice(0, 300)));
          } else if (
            !("code" in data) ||
            typeof data.code !== "string" ||
            !data.code ||
            data.code.length > 2000
          )
            stop();
          else resolve(data.code);
        },
        { signal: lifetime.signal },
      );
    });
    if (frame) frame.src = url.href;
    else source.location.replace(url.href);
    const code = await Promise.race([response, stopped]);
    signal.throwIfAborted();
    return { code, codeVerifier: verifier, nonce, redirectUri: rootRedirectUri };
  } finally {
    clearTimeout(timeout);
    clearInterval(watch);
    stop();
    frame?.remove();
    if (popup && !popup.closed) popup.close();
  }
}

/**
 * What the provider came back with, once: the code and its verifier, or why there
 * is none. Null when this page load is not a return from a provider. Clears the
 * address bar either way, so the code is not left in history.
 */
function takeCallback(): RedirectCallback | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  if (!code && !error) return null;

  const saved = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  const clean = new URL(window.location.href);
  for (const name of ["code", "state", "error", "error_description", "session_state"]) {
    clean.searchParams.delete(name);
  }

  let pending: Pending | null;
  try {
    pending = saved ? (JSON.parse(saved) as Pending) : null;
  } catch {
    pending = null;
  }
  const valid = !!pending?.state && pending.state === params.get("state");
  // Restore the page it started from before the router mounts, such as a shared chat. Never take a
  // destination from the provider or leave this deployment's base path.
  let destination = clean;
  if (valid && pending?.returnTo?.startsWith("/")) {
    const path = URL.parse(pending.returnTo, clean);
    if (path?.origin === clean.origin && path.pathname.startsWith(new URL(redirectUri()).pathname))
      destination = path;
  }
  window.history.replaceState(window.history.state, "", destination.href);

  const input =
    valid && code && !error && pending
      ? {
          code,
          codeVerifier: pending.verifier,
          redirectUri: pending.redirectUri,
          nonce: pending.nonce,
        }
      : null;
  if (pending?.provider === "analyst" || pending?.provider === "gitlab-plugin") {
    const { provider: to, userId, chat } = pending;
    pendingConnection = { to, userId, input, chat };
    return { provider: to };
  }
  // Checked for an error too: anyone can link here with ?error=, and its text is shown.
  if (!pending || !valid) {
    return { error: "That sign-in was not started from this tab. Sign in again." };
  }
  if (!input) {
    return { error: `Sign-in did not complete: ${params.get("error_description") ?? error}` };
  }
  return { provider: pending.provider, ...input };
}

/** Read when the app loads, before anything else can change the address. */
export const redirectCallback: RedirectCallback | null =
  typeof window === "undefined" ? null : takeCallback();

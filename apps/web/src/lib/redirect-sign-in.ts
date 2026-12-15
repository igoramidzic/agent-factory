/**
 * Signing in by leaving for a provider and coming back: the authorization code
 * flow with PKCE, for a company identity provider (OpenID Connect) or for GitLab.
 * The browser comes back to the app's own address with a code; the API trades
 * the code (and the verifier only this tab knows) for tokens.
 */

const KEY = "af.redirect-sign-in";

export type RedirectProvider = "oidc" | "gitlab";

interface Pending {
  provider: RedirectProvider;
  state: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
}

export type RedirectCallback =
  | {
      provider: RedirectProvider;
      code: string;
      codeVerifier: string;
      redirectUri: string;
      nonce: string;
    }
  | { error: string };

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

/** Leaves the page for the provider's sign-in. */
export async function startRedirectSignIn(
  provider: RedirectProvider,
  target: { authorizationEndpoint: string; clientId: string; scope: string },
): Promise<void> {
  const verifier = random(48);
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const pending: Pending = {
    provider,
    state: random(24),
    verifier,
    nonce: random(24),
    redirectUri: redirectUri(),
  };
  sessionStorage.setItem(KEY, JSON.stringify(pending));
  const query = new URLSearchParams({
    client_id: target.clientId,
    redirect_uri: pending.redirectUri,
    response_type: "code",
    scope: target.scope,
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const url = new URL(target.authorizationEndpoint);
  for (const [name, value] of query) url.searchParams.set(name, value);
  window.location.assign(url.href);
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
  window.history.replaceState(window.history.state, "", clean.href);

  let pending: Pending | null;
  try {
    pending = saved ? (JSON.parse(saved) as Pending) : null;
  } catch {
    pending = null;
  }
  // Checked for an error too: anyone can link here with ?error=, and its text is shown.
  if (!pending || pending.state !== params.get("state")) {
    return { error: "That sign-in was not started from this tab. Sign in again." };
  }
  if (error) {
    return { error: `Sign-in did not complete: ${params.get("error_description") ?? error}` };
  }
  return {
    provider: pending.provider,
    code: code!,
    codeVerifier: pending.verifier,
    redirectUri: pending.redirectUri,
    nonce: pending.nonce,
  };
}

/** Read when the app loads, before anything else can change the address. */
export const redirectCallback: RedirectCallback | null =
  typeof window === "undefined" ? null : takeCallback();

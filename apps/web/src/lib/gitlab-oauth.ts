/**
 * "Sign in with GitLab": GitLab's OAuth authorization code flow with PKCE. The
 * browser goes to GitLab and comes back to the app's own address with a code;
 * the API trades the code (and the verifier only this tab knows) for tokens.
 */

import type { GitLabOAuthConfig } from "@af/core/api-contract";

const KEY = "af.gitlab-oauth";

interface Pending {
  state: string;
  verifier: string;
  redirectUri: string;
}

export type GitLabCallback =
  { code: string; codeVerifier: string; redirectUri: string } | { error: string };

/** The address GitLab sends people back to: the app's own, as its <base> names it. */
export function gitlabRedirectUri(): string {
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

/** Leaves the page for GitLab's sign-in. */
export async function startGitLabSignIn(config: GitLabOAuthConfig): Promise<void> {
  const verifier = random(48);
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const pending: Pending = { state: random(24), verifier, redirectUri: gitlabRedirectUri() };
  sessionStorage.setItem(KEY, JSON.stringify(pending));
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: pending.redirectUri,
    response_type: "code",
    scope: config.scope,
    state: pending.state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  window.location.assign(`${config.url}/oauth/authorize?${query.toString()}`);
}

/**
 * What GitLab came back with, once: the code and its verifier, or why there is
 * none. Null when this page load is not a return from GitLab. Clears the address
 * bar either way, so the code is not left in history.
 */
function takeGitLabCallback(): GitLabCallback | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  if (!code && !error) return null;

  const saved = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  const clean = new URL(window.location.href);
  for (const name of ["code", "state", "error", "error_description"]) {
    clean.searchParams.delete(name);
  }
  window.history.replaceState(window.history.state, "", clean.href);

  if (error) {
    return { error: `GitLab did not sign you in: ${params.get("error_description") ?? error}` };
  }
  let pending: Pending | null;
  try {
    pending = saved ? (JSON.parse(saved) as Pending) : null;
  } catch {
    pending = null;
  }
  if (!pending || pending.state !== params.get("state")) {
    return { error: "That sign-in was not started from this tab. Sign in again." };
  }
  return { code: code!, codeVerifier: pending.verifier, redirectUri: pending.redirectUri };
}

/** Read when the app loads, before anything else can change the address. */
export const gitlabCallback: GitLabCallback | null =
  typeof window === "undefined" ? null : takeGitLabCallback();

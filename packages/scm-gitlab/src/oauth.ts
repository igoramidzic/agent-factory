/**
 * Signing in through GitLab itself: an OAuth application registered in GitLab,
 * the authorization code flow with PKCE, and no client secret (the application
 * is not "confidential"). Whatever GitLab's own sign-in is, SSO through a company
 * identity provider included, is what the person sees.
 *
 * GitLab's OAuth access tokens last two hours. Each comes with a refresh token
 * that can be used once: refreshing gives a new pair and retires the old one.
 */

import type { AccountStore, SecretBox } from "@af/core";
import { ScmError } from "./api";

export interface GitLabOAuthClient {
  /** The instance, as AF_SCM_GITLAB_URL. */
  url: string;
  /** The application ID GitLab shows for the OAuth application. */
  clientId: string;
  fetch?: typeof fetch;
}

/** What is kept, encrypted, for each person. A personal access token has only `accessToken`. */
export interface GitLabCredentials {
  accessToken: string;
  refreshToken?: string;
  /** Milliseconds since the epoch. Absent: does not expire, as far as the factory knows. */
  expiresAt?: number;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

async function tokenRequest(
  client: GitLabOAuthClient,
  params: Record<string, string>,
  now: number,
): Promise<GitLabCredentials> {
  const endpoint = `${client.url.replace(/\/+$/, "")}/oauth/token`;
  const doFetch = client.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ client_id: client.clientId, ...params }).toString(),
    });
  } catch (error) {
    throw new ScmError(
      `GitLab sign-in: could not reach ${endpoint} (${error instanceof Error ? error.message : String(error)}).`,
      undefined,
      { cause: error },
    );
  }
  const body = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || typeof body.access_token !== "string") {
    const detail =
      typeof body.error_description === "string"
        ? body.error_description
        : typeof body.error === "string"
          ? body.error
          : `HTTP ${response.status}`;
    throw new ScmError(`GitLab sign-in: ${detail}`, response.status);
  }
  return {
    accessToken: body.access_token,
    ...(typeof body.refresh_token === "string" && { refreshToken: body.refresh_token }),
    ...(typeof body.expires_in === "number" && { expiresAt: now + body.expires_in * 1000 }),
  };
}

/** Trades the code GitLab sent the browser back with for tokens. */
export function exchangeGitLabCode(
  client: GitLabOAuthClient,
  input: { code: string; codeVerifier: string; redirectUri: string },
  now = Date.now(),
): Promise<GitLabCredentials> {
  return tokenRequest(
    client,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    },
    now,
  );
}

/** New tokens for a refresh token, which GitLab then retires. */
export function refreshGitLabCredentials(
  client: GitLabOAuthClient,
  refreshToken: string,
  now = Date.now(),
): Promise<GitLabCredentials> {
  return tokenRequest(client, { grant_type: "refresh_token", refresh_token: refreshToken }, now);
}

export function sealGitLabCredentials(secrets: SecretBox, credentials: GitLabCredentials): string {
  return secrets.seal(JSON.stringify(credentials));
}

/** The stored credentials; null when they are missing or do not open. */
export function openGitLabCredentials(
  secrets: SecretBox,
  sealed: string | null | undefined,
): GitLabCredentials | null {
  if (!sealed) return null;
  const opened = secrets.open(sealed);
  if (!opened) return null;
  try {
    const parsed = JSON.parse(opened) as Record<string, unknown>;
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      ...(typeof parsed.refreshToken === "string" && { refreshToken: parsed.refreshToken }),
      ...(typeof parsed.expiresAt === "number" && { expiresAt: parsed.expiresAt }),
    };
  } catch {
    return null;
  }
}

const expired = (credentials: GitLabCredentials, now: number) =>
  credentials.expiresAt !== undefined && credentials.expiresAt <= now;

export interface CurrentGitLabTokenOptions {
  store: Pick<AccountStore, "getScmAccountForUser" | "renewScmCredentials">;
  secrets: SecretBox;
  userId: string;
  /**
   * Undefined where no OAuth application is configured: tokens are then used as
   * stored. Required, so that no caller leaves out refreshing by accident.
   */
  oauth: GitLabOAuthClient | undefined;
  now?: () => number;
  /** Told when a refresh fails; the token may still be usable. */
  onRefreshError?: (error: unknown) => void;
}

/** A token with less than this left is refreshed first, so that work can finish with it. */
const MIN_VALID_MS = 5 * 60_000;

/** Refreshes under way in this process, by refresh token. GitLab accepts each one once. */
const refreshing = new Map<string, Promise<string>>();

/**
 * The person's GitLab token, refreshed first when it is about to expire. Null
 * when they have none, or only an expired one that cannot be refreshed: they
 * sign in again.
 */
export async function currentGitLabToken(
  options: CurrentGitLabTokenOptions,
): Promise<string | null> {
  const { store, secrets, userId } = options;
  const now = options.now ?? Date.now;
  const account = await store.getScmAccountForUser(userId, "gitlab");
  const credentials = openGitLabCredentials(secrets, account?.credentials);
  if (!account || !credentials) return null;

  const fresh = credentials.expiresAt === undefined || credentials.expiresAt - now() > MIN_VALID_MS;
  if (fresh || !credentials.refreshToken || !options.oauth) {
    return expired(credentials, now()) ? null : credentials.accessToken;
  }

  const { oauth } = options;
  const { refreshToken } = credentials;
  const refresh = async () => {
    // A refresh can finish between reading the pair above and getting here. A second one
    // would retire the token that the first one's readers are using.
    const latest = await store.getScmAccountForUser(userId, "gitlab");
    const stored = openGitLabCredentials(secrets, latest?.credentials);
    if (stored && stored.refreshToken !== refreshToken && !expired(stored, now())) {
      return stored.accessToken;
    }
    if (!latest?.credentials) throw new ScmError("GitLab was disconnected.");
    const refreshed = await refreshGitLabCredentials(oauth, refreshToken, now());
    const kept = await store.renewScmCredentials({
      userId,
      provider: "gitlab",
      previous: latest.credentials,
      credentials: sealGitLabCredentials(secrets, refreshed),
    });
    // The person disconnected, or connected again. What they did last counts.
    if (!kept) throw new ScmError("The GitLab connection changed while it was renewed.");
    return refreshed.accessToken;
  };

  try {
    // Reading several repositories at once asks for the token several times: share one refresh.
    let pending = refreshing.get(refreshToken);
    if (!pending) {
      pending = refresh().finally(() => refreshing.delete(refreshToken));
      refreshing.set(refreshToken, pending);
    }
    return await pending;
  } catch (error) {
    options.onRefreshError?.(error);
    // Two processes can refresh at the same moment, and only one of them
    // wins: the other finds the winner's tokens stored.
    const again = await store.getScmAccountForUser(userId, "gitlab");
    const stored = openGitLabCredentials(secrets, again?.credentials);
    if (!stored) return null;
    if (stored.accessToken !== credentials.accessToken && !expired(stored, now())) {
      return stored.accessToken;
    }
    return expired(credentials, now()) ? null : credentials.accessToken;
  }
}

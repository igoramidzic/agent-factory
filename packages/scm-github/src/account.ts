/**
 * Account port on a GitHub App. People sign in with the device flow (a code typed
 * at github.com, so the CLI needs no browser callback and holds no secret), and
 * choose repositories by installing the App. What they can use here is what
 * GitHub says both things are true of: the App is installed on it, and they can
 * push to it.
 */

import {
  AccountAuthError,
  type AccountProfile,
  type AccountProvider,
  type AccountRepo,
  type AccountTokens,
  type DevicePoll,
} from "@af/core";
import { ScmError } from "./github";

export interface GitHubAccountOptions {
  clientId: string;
  /** Only needed to refresh tokens of an App whose user tokens expire. */
  clientSecret?: string | undefined;
  /** The App's URL name: github.com/apps/<slug>. */
  appSlug: string;
  /** Defaults to https://api.github.com; set for GitHub Enterprise Server. */
  apiUrl?: string | undefined;
  fetch?: typeof fetch;
}

const PAGE_SIZE = 100;
// A sanity bound, not a product limit: 50 installations of 2,000 repositories each.
const MAX_PAGES = 20;
const MAX_INSTALLATIONS = 50;

interface TokenPayload {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
  interval?: number;
}

function webOrigin(apiUrl: string): string {
  const url = new URL(apiUrl);
  const host = url.hostname === "api.github.com" ? "github.com" : url.host;
  return `${url.protocol}//${host}`;
}

function toTokens(payload: TokenPayload, now: number): AccountTokens {
  return {
    accessToken: payload.access_token!,
    ...(payload.refresh_token ? { refreshToken: payload.refresh_token } : {}),
    ...(payload.expires_in
      ? { expiresAt: new Date(now + payload.expires_in * 1000).toISOString() }
      : {}),
  };
}

export function createGitHubAccountProvider(options: GitHubAccountOptions): AccountProvider {
  const apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const origin = webOrigin(apiUrl);
  const doFetch = options.fetch ?? fetch;

  /** The OAuth endpoints live on the web origin, not the API, and take form bodies. */
  async function oauth(path: string, params: Record<string, string>): Promise<TokenPayload> {
    const response = await doFetch(`${origin}${path}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
    if (!response.ok) {
      throw new ScmError(`GitHub ${path} answered ${response.status}.`, response.status);
    }
    return (await response.json()) as TokenPayload;
  }

  async function api<T>(accessToken: string, path: string): Promise<T> {
    const response = await doFetch(`${apiUrl}${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${accessToken}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "agent-factory",
      },
    });
    if (response.status === 401) {
      throw new AccountAuthError("GitHub no longer accepts this sign-in.");
    }
    if (!response.ok) {
      throw new ScmError(`GitHub GET ${path} answered ${response.status}.`, response.status);
    }
    return (await response.json()) as T;
  }

  return {
    id: "github",
    installUrl: `${origin}/apps/${options.appSlug}/installations/new`,

    async startDeviceLogin() {
      const payload = (await oauth("/login/device/code", {
        client_id: options.clientId,
      })) as unknown as {
        device_code?: string;
        user_code?: string;
        verification_uri?: string;
        expires_in?: number;
        interval?: number;
        error?: string;
        error_description?: string;
      };
      if (!payload.device_code || !payload.user_code || !payload.verification_uri) {
        // `device_flow_disabled` is the usual one: a checkbox in the App's settings.
        throw new ScmError(
          `GitHub would not start a device sign-in: ${payload.error_description ?? payload.error ?? "no code returned"}`,
        );
      }
      return {
        deviceCode: payload.device_code,
        userCode: payload.user_code,
        verificationUri: payload.verification_uri,
        expiresIn: payload.expires_in ?? 900,
        interval: payload.interval ?? 5,
      };
    },

    async pollDeviceLogin(deviceCode): Promise<DevicePoll> {
      const now = Date.now();
      const payload = await oauth("/login/oauth/access_token", {
        client_id: options.clientId,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
      if (payload.access_token) return { status: "granted", tokens: toTokens(payload, now) };
      switch (payload.error) {
        case "authorization_pending":
          return { status: "pending" };
        case "slow_down":
          return { status: "slow_down", interval: payload.interval ?? 10 };
        case "access_denied":
          return { status: "denied" };
        case "expired_token":
        case "incorrect_device_code":
          return { status: "expired" };
        default:
          throw new ScmError(
            `GitHub sign-in failed: ${payload.error_description ?? payload.error ?? "unknown error"}`,
          );
      }
    },

    async refresh(tokens) {
      if (!tokens.refreshToken) {
        throw new AccountAuthError("The GitHub sign-in has expired.");
      }
      const now = Date.now();
      const payload = await oauth("/login/oauth/access_token", {
        client_id: options.clientId,
        ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
      });
      if (!payload.access_token) {
        throw new AccountAuthError(
          `The GitHub sign-in could not be renewed: ${payload.error_description ?? payload.error ?? "no token returned"}`,
        );
      }
      return toTokens(payload, now);
    },

    async getProfile(accessToken): Promise<AccountProfile> {
      const user = await api<{ id: number; login: string; name: string | null }>(
        accessToken,
        "/user",
      );
      // Needs the App's "Email addresses: read" account permission. Without it the
      // person simply has no address here; a profile's public email is not used,
      // because only this list says which addresses GitHub has verified.
      let email: string | null = null;
      try {
        const emails = await api<{ email: string; primary: boolean; verified: boolean }[]>(
          accessToken,
          "/user/emails",
        );
        email = emails.find((entry) => entry.primary && entry.verified)?.email ?? null;
      } catch (error) {
        if (error instanceof AccountAuthError) throw error;
      }
      return { subject: String(user.id), login: user.login, name: user.name || user.login, email };
    },

    async listRepos(accessToken): Promise<AccountRepo[]> {
      const installations: { id: number }[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const batch = await api<{ installations: { id: number }[] }>(
          accessToken,
          `/user/installations?per_page=${PAGE_SIZE}&page=${page}`,
        );
        installations.push(...batch.installations);
        if (batch.installations.length < PAGE_SIZE) break;
      }

      const repos = new Map<string, AccountRepo>();
      for (const installation of installations.slice(0, MAX_INSTALLATIONS)) {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const batch = await api<{
            repositories: {
              full_name: string;
              description: string | null;
              default_branch: string;
              archived?: boolean;
              permissions?: { push?: boolean };
            }[];
          }>(
            accessToken,
            `/user/installations/${installation.id}/repositories?per_page=${PAGE_SIZE}&page=${page}`,
          );
          for (const repo of batch.repositories) {
            // `permissions` are this person's own. Someone who can only read a
            // repository must not be able to have the App push to it for them.
            if (!repo.permissions?.push || repo.archived) continue;
            repos.set(repo.full_name.toLowerCase(), {
              slug: repo.full_name,
              description: repo.description ?? "",
              defaultBranch: repo.default_branch,
            });
          }
          if (batch.repositories.length < PAGE_SIZE) break;
        }
      }
      return [...repos.values()].sort((a, b) => a.slug.localeCompare(b.slug));
    },
  };
}

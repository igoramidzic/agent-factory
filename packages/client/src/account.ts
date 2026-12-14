/**
 * Signing in and connected accounts. Separate from the task client because
 * signing in is the one thing done without a token.
 */

import type { z } from "zod";
import {
  API_PREFIX,
  ROUTES,
  connectionSchema,
  connectionsResponseSchema,
  deviceLoginResponseSchema,
  devicePollResponseSchema,
  gitlabLoginResponseSchema,
  gitlabOAuthConfigSchema,
  oidcConfigSchema,
  oidcLoginResponseSchema,
  okResponseSchema,
  type ConnectionDto,
  type ConnectionsResponse,
  type DeviceLoginResponse,
  type DevicePollResponse,
  type GitLabLoginResponse,
  type GitLabOAuthConfig,
  type GitLabOAuthLoginRequest,
  type OidcConfig,
  type OidcLoginRequest,
  type OidcLoginResponse,
} from "@af/core/api-contract";
import { toApiError } from "./client";
import { ApiError, isAbortError } from "./errors";

export interface AccountClientOptions {
  baseUrl: string;
  /** Not needed for `startLogin` and `pollLogin`. */
  token?: string | undefined;
  fetch?: typeof fetch;
}

export interface AccountClient {
  /** Starts a sign-in: the person enters `userCode` at `verificationUri`. */
  startLogin(): Promise<DeviceLoginResponse>;
  /** `pending` until they have; then the API token, once. */
  pollLogin(deviceCode: string): Promise<DevicePollResponse>;
  connections(): Promise<ConnectionsResponse>;
  /** Exchanges a GitLab access token for an Agent Factory one: see AF_GITLAB_SIGNIN. */
  gitlabLogin(gitlabToken: string): Promise<GitLabLoginResponse>;
  /** The OAuth application to sign in with; ApiError `signin_disabled` when there is none. */
  gitlabOAuthConfig(): Promise<GitLabOAuthConfig>;
  /** Trades the code GitLab sent the browser back with for a token of the factory's own. */
  gitlabOAuthLogin(input: GitLabOAuthLoginRequest): Promise<GitLabLoginResponse>;
  /** The company identity provider to sign in with; ApiError `signin_disabled` when there is none. */
  oidcConfig(): Promise<OidcConfig>;
  /** Trades the code the identity provider sent the browser back with for a token of the factory's own. */
  oidcLogin(input: OidcLoginRequest): Promise<OidcLoginResponse>;
  /** Re-reads which repositories the person has given the factory. */
  syncConnection(provider: string): Promise<ConnectionDto>;
  /** Revokes the token this client was created with. */
  logout(): Promise<void>;
}

export function createAccountClient(options: AccountClientOptions): AccountClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;

  async function call<S extends z.ZodType>(
    method: "GET" | "POST",
    route: string,
    schema: S,
    body?: unknown,
  ): Promise<z.output<S>> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${API_PREFIX}${route}`, {
        method,
        headers: {
          accept: "application/json",
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      throw new ApiError(
        0,
        "network_error",
        `Cannot reach the Agent Factory API at ${baseUrl}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    if (!response.ok) throw await toApiError(response);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new ApiError(response.status, "invalid_response", `Unexpected response from ${route}.`);
    }
    return parsed.data;
  }

  return {
    startLogin: () => call("POST", ROUTES.authDevice, deviceLoginResponseSchema),
    pollLogin: (deviceCode) =>
      call("POST", ROUTES.authDevicePoll, devicePollResponseSchema, { deviceCode }),
    gitlabLogin: (gitlabToken) =>
      call("POST", ROUTES.authGitlab, gitlabLoginResponseSchema, { token: gitlabToken }),
    gitlabOAuthConfig: () => call("GET", ROUTES.authGitlabOAuth, gitlabOAuthConfigSchema),
    gitlabOAuthLogin: (input) =>
      call("POST", ROUTES.authGitlabOAuth, gitlabLoginResponseSchema, input),
    oidcConfig: () => call("GET", ROUTES.authOidc, oidcConfigSchema),
    oidcLogin: (input) => call("POST", ROUTES.authOidc, oidcLoginResponseSchema, input),
    connections: () => call("GET", ROUTES.connections, connectionsResponseSchema),
    syncConnection: (provider) => call("POST", ROUTES.connectionSync(provider), connectionSchema),
    logout: async () => {
      await call("POST", ROUTES.authLogout, okResponseSchema);
    },
  };
}

/**
 * Signing in. Separate from the task client because
 * signing in is the one thing done without a token.
 */

import type { z } from "zod";
import {
  ROUTES,
  tokenUsageSchema,
  type TokenUsage,
  gitlabLoginResponseSchema,
  gitlabOAuthConfigSchema,
  oidcConfigSchema,
  oidcLoginResponseSchema,
  okResponseSchema,
  type GitLabLoginResponse,
  type GitLabOAuthConfig,
  type GitLabOAuthLoginRequest,
  type OidcConfig,
  type OidcLoginRequest,
  type OidcLoginResponse,
} from "@af/core/api-contract";
import { connect, type ConnectionOptions } from "./connection";
import { ApiError } from "./errors";

export interface AccountClient {
  tokenUsage(timeZone: string): Promise<TokenUsage>;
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
  /** Connect Codebase Analyst for the current factory session. */
  analystConfig(signal?: AbortSignal): Promise<OidcConfig>;
  connectAnalyst(input: OidcLoginRequest, signal?: AbortSignal): Promise<{ ok: true }>;
  /** Revokes the token this client was created with. */
  logout(): Promise<void>;
}

export function createAccountClient(options: ConnectionOptions): AccountClient {
  const { url, send } = connect(options);

  async function call<S extends z.ZodType>(
    method: "GET" | "POST",
    route: string,
    schema: S,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<z.output<S>> {
    const post = method === "POST";
    const response = await send(url(route), {
      method,
      ...(signal && { signal }),
      headers: {
        accept: "application/json",
        ...(post && { "content-type": "application/json" }),
      },
      ...(post && { body: JSON.stringify(body ?? {}) }),
    });
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new ApiError(response.status, "invalid_response", `Unexpected response from ${route}.`);
    }
    return parsed.data;
  }

  return {
    tokenUsage: (timeZone) =>
      call(
        "GET",
        `${ROUTES.tokenUsage}?timeZone=${encodeURIComponent(timeZone)}`,
        tokenUsageSchema,
      ),
    gitlabLogin: (gitlabToken) =>
      call("POST", ROUTES.authGitlab, gitlabLoginResponseSchema, { token: gitlabToken }),
    gitlabOAuthConfig: () => call("GET", ROUTES.authGitlabOAuth, gitlabOAuthConfigSchema),
    gitlabOAuthLogin: (input) =>
      call("POST", ROUTES.authGitlabOAuth, gitlabLoginResponseSchema, input),
    oidcConfig: () => call("GET", ROUTES.authOidc, oidcConfigSchema),
    oidcLogin: (input) => call("POST", ROUTES.authOidc, oidcLoginResponseSchema, input),
    analystConfig: (signal) => call("GET", ROUTES.analyst, oidcConfigSchema, undefined, signal),
    connectAnalyst: (input, signal) =>
      call("POST", ROUTES.analyst, okResponseSchema, input, signal),
    logout: async () => {
      await call("POST", ROUTES.authLogout, okResponseSchema);
    },
  };
}

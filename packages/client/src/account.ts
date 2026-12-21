/**
 * Signing in. Separate from the task client because
 * signing in is the one thing done without a token.
 */

import type { z } from "zod";
import {
  API_PREFIX,
  ROUTES,
  issuedMcpTokenSchema,
  tokenUsageSchema,
  type TokenUsage,
  mcpTokensSchema,
  type IssuedMcpToken,
  type McpTokenDto,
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
import { toApiError } from "./client";
import { ApiError, isAbortError } from "./errors";

export interface AccountClientOptions {
  baseUrl: string;
  /** Not needed for signing in. */
  token?: string | undefined;
  fetch?: typeof fetch;
}

export interface AccountClient {
  tokenUsage(timeZone: string): Promise<TokenUsage>;
  listMcpTokens(): Promise<McpTokenDto[]>;
  createMcpToken(name: string): Promise<IssuedMcpToken>;
  revokeMcpToken(id: string): Promise<void>;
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

export function createAccountClient(options: AccountClientOptions): AccountClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;

  async function call<S extends z.ZodType>(
    method: "GET" | "POST" | "DELETE",
    route: string,
    schema: S,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<z.output<S>> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${API_PREFIX}${route}`, {
        method,
        ...(signal && { signal }),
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
    tokenUsage: (timeZone) =>
      call(
        "GET",
        `${ROUTES.tokenUsage}?timeZone=${encodeURIComponent(timeZone)}`,
        tokenUsageSchema,
      ),
    listMcpTokens: () => call("GET", ROUTES.mcpTokens, mcpTokensSchema),
    createMcpToken: (name) => call("POST", ROUTES.mcpTokens, issuedMcpTokenSchema, { name }),
    revokeMcpToken: async (id) => {
      await call("DELETE", ROUTES.mcpToken(id), okResponseSchema);
    },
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

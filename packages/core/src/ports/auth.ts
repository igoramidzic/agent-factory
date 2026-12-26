import type { Principal } from "../domain";

/**
 * Auth port. The API asks one question: who is this request from?
 * Signing in with GitLab or OpenID Connect ends in an API token, so tokens are what it checks.
 */
export interface AuthProvider {
  readonly id: string;
  /** Returns null when the credentials are missing or invalid. */
  authenticate(
    headers: {
      authorization?: string | undefined;
      host?: string | undefined;
      origin?: string | undefined;
    },
    allowMcpToken?: boolean,
  ): Promise<Principal | null>;
}

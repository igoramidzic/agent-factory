import type { Principal } from "../domain";

/**
 * Auth port. The API asks one question: who is this request from?
 * API tokens are the first adapter; an OIDC verifier for Okta is the next.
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

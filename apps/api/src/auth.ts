/**
 * API-token adapter for the auth port. A token is shown once at creation; only its
 * SHA-256 is stored. Replacing this file's provider with an OIDC verifier (Okta) is
 * the whole of an auth migration: the API only ever sees a Principal.
 */

import { createHash, randomBytes } from "node:crypto";
import type { AuthProvider, DirectoryStore } from "@af/core";

export const TOKEN_PREFIX = "af_";

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createTokenAuth(
  directory: Pick<DirectoryStore, "findUserByTokenHash">,
): AuthProvider {
  return {
    id: "token",
    async authenticate(headers) {
      const match = /^Bearer\s+(\S+)$/i.exec(headers.authorization ?? "");
      const token = match?.[1];
      if (!token?.startsWith(TOKEN_PREFIX)) return null;
      const user = await directory.findUserByTokenHash(hashToken(token));
      if (!user) return null;
      return {
        userId: user.id,
        email: user.email,
        displayName: user.displayName,
        isAdmin: user.isAdmin,
      };
    },
  };
}

/** Adding an auth adapter means adding a case here. */
export function createAuthProvider(id: string, directory: DirectoryStore): AuthProvider {
  switch (id) {
    case "token":
      return createTokenAuth(directory);
    default:
      throw new Error(`Unknown auth provider "${id}". Known: token.`);
  }
}

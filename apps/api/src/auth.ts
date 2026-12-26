/**
 * Adapters for the auth port.
 *
 * `local`: the factory runs on one person's machine and listens on that machine
 * only, so whoever reaches the API is that person. No tokens, no sign-in.
 *
 * `token`: API tokens, for a deployment several people share. The operator hands
 * them out, or signing in with GitLab or an identity provider does. A token is
 * shown once at creation; only its SHA-256 is stored.
 */

import { createHash, randomBytes } from "node:crypto";
import { MCP_TOKEN_PREFIX, type AuthProvider, type DirectoryStore, type Principal } from "@af/core";

export const TOKEN_PREFIX = "af_";

export function generateMcpToken(): string {
  return MCP_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function generateToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The token of an `Authorization: Bearer` header. */
export const bearerToken = (authorization: string | undefined): string | undefined =>
  /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];

export function createTokenAuth(
  directory: Pick<DirectoryStore, "findUserByTokenHash">,
): AuthProvider {
  return {
    id: "token",
    async authenticate(headers, allowMcpToken = false) {
      const token = bearerToken(headers.authorization);
      if (!token) return null;
      const mcp = token.startsWith(MCP_TOKEN_PREFIX);
      if (mcp ? !allowMcpToken : !token.startsWith(TOKEN_PREFIX)) return null;
      const user = await directory.findUserByTokenHash(hashToken(token), mcp);
      if (!user) return null;
      return {
        userId: user.id,
        ...(user.gitlabSession && { gitlabSession: true as const }),
        ...(user.analystSessionId && { analystSessionId: user.analystSessionId }),
        email: user.email,
        displayName: user.displayName,
        isAdmin: user.isAdmin,
      };
    },
  };
}

export interface LocalIdentity {
  email: string;
  displayName: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True for a Host or Origin header value that names this machine. */
function isLoopback(value: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(value.includes("://") ? value : `http://${value}`).hostname);
  } catch {
    return false;
  }
}

/**
 * Every request is the one local user, who is created on first use and may use
 * every TLA in the catalog. A user of that email already in the catalog file is
 * kept as written there, and made an admin.
 */
export function createLocalAuth(
  directory: Pick<DirectoryStore, "findUserByEmail" | "upsertUser">,
  identity: LocalIdentity,
): AuthProvider {
  let principal: Promise<Principal> | undefined;
  const resolve = async (): Promise<Principal> => {
    const existing = await directory.findUserByEmail(identity.email);
    const user =
      existing?.isAdmin === true
        ? existing
        : await directory.upsertUser({
            email: identity.email,
            displayName: existing?.displayName ?? identity.displayName,
            isAdmin: true,
            scmLogins: existing?.scmLogins ?? {},
          });
    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      isAdmin: user.isAdmin,
    };
  };
  return {
    id: "local",
    async authenticate(headers) {
      // No credentials are asked for, so the request must have been addressed to
      // this machine by name, and not sent by a page from somewhere else: a web
      // page elsewhere can point its own host name at 127.0.0.1.
      if (headers.host !== undefined && !isLoopback(headers.host)) return null;
      if (headers.origin !== undefined && !isLoopback(headers.origin)) return null;
      principal ??= resolve();
      try {
        return await principal;
      } catch (error) {
        // Not remembered: the next request tries again (the database may be starting).
        principal = undefined;
        throw error;
      }
    },
  };
}

/** Adding an auth adapter means adding a case here. */
export function createAuthProvider(
  id: string,
  directory: DirectoryStore,
  local?: LocalIdentity,
): AuthProvider {
  switch (id) {
    case "local":
      if (!local) throw new Error("The local auth provider needs to know who the local user is.");
      return createLocalAuth(directory, local);
    case "token":
      return createTokenAuth(directory);
    default:
      throw new Error(`Unknown auth provider "${id}". Known: local, token.`);
  }
}

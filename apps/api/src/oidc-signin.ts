/**
 * Signing in with a company identity provider (OpenID Connect: Okta, Entra ID,
 * Google...), which only says who someone is. They connect a GitLab account of their
 * own as a plugin, or the factory reaches its repositories with one token (GITLAB_TOKEN)
 * and opens merge requests as itself, naming them as the requester.
 *
 * The browser does the authorization code flow with PKCE against the provider
 * and comes back with a code. The API trades the code for tokens at the
 * provider's token endpoint (no client secret: a single-page application), checks
 * the ID token's signature against the provider's published keys, and hands the
 * browser a token of the factory's own.
 */

import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import {
  errorMessage,
  type DirectoryStore,
  type OidcConfig,
  type OidcLoginRequest,
  type OidcLoginResponse,
  type User,
} from "@af/core";
import { generateToken, hashToken } from "./auth";
import { HttpError } from "./errors";

export interface OidcSignInOptions {
  /** The issuer exactly as the provider's tokens name it, e.g. https://login.example.com/oauth2/default. */
  issuer: string;
  clientId: string;
  /** See AF_OIDC_REDIRECT_URI. Absent: people come back to the web app's own address. */
  redirectUri?: string;
  /** Only people in one of these groups (the `groups` claim) may sign in. Empty: anyone the provider signs in. */
  allowedGroups: readonly string[];
  /** When there is no group rule: `open`, or only the emails in `allow` and people already known. */
  signup: { mode: "allowlist" | "open"; allow: ReadonlySet<string> };
  store: Pick<DirectoryStore, "findUserByEmail" | "upsertUser" | "createApiToken">;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface OidcSignIn {
  /** What the browser needs to send people to the provider. */
  config(): Promise<OidcConfig>;
  signInWithCode(input: OidcLoginRequest): Promise<OidcLoginResponse>;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

interface Jwk extends JsonWebKey {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
}

/** Clocks differ; tokens a little early or late are still accepted. */
const SKEW_SECONDS = 120;

const trimSlash = (value: string) => value.replace(/\/+$/, "");

function decodePart(part: string | undefined): Record<string, unknown> {
  if (!part) throw new Error("the token is not a JWT");
  const parsed: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("the token is not a JWT");
  return parsed as Record<string, unknown>;
}

const stringClaim = (claims: Record<string, unknown>, name: string): string | undefined => {
  const value = claims[name];
  return typeof value === "string" && value ? value : undefined;
};

/** Shared PKCE exchange. Verifying a provider response alone creates no
 * account, login, or connection to the factory. */
export function createOidcProvider(
  options: Pick<OidcSignInOptions, "issuer" | "clientId" | "fetch" | "now">,
  scope: string,
) {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const issuer = trimSlash(options.issuer);
  async function getJson<T>(what: string, url: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      // A provider that does not answer must not leave the person waiting for good.
      response = await doFetch(url, {
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
        ...init,
      });
    } catch (error) {
      throw new HttpError(
        502,
        "idp_unreachable",
        `Could not reach the sign-in provider for ${what} at ${url}: ${errorMessage(error)}`,
      );
    }
    const body = (await response.json().catch(() => undefined)) as
      Record<string, unknown> | undefined;
    if (!response.ok || !body) {
      const detail =
        (typeof body?.error_description === "string" && body.error_description) ||
        (typeof body?.error === "string" && body.error) ||
        `HTTP ${response.status}`;
      const refused = response.status >= 400 && response.status < 500;
      throw new HttpError(
        refused ? 401 : 502,
        refused ? "unauthorized" : "idp_unreachable",
        `The sign-in provider refused ${what}: ${detail}`,
      );
    }
    return body as T;
  }

  let discovery: Promise<Discovery> | null = null;
  function discover(): Promise<Discovery> {
    discovery ??= getJson<Discovery>(
      "its configuration",
      `${issuer}/.well-known/openid-configuration`,
    )
      .then((metadata) => {
        if (
          trimSlash(metadata.issuer) !== issuer ||
          (issuer.startsWith("https://") &&
            ![metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri].every(
              (endpoint) => URL.parse(endpoint)?.protocol === "https:",
            ))
        )
          throw new HttpError(502, "idp_unreachable", "Invalid sign-in provider configuration.");
        return metadata;
      })
      .catch((error: unknown) => {
        discovery = null; // Try again next time.
        throw error;
      });
    return discovery;
  }

  let keys: { at: number; keys: Jwk[] } | null = null;
  async function keyFor(kid: string | undefined): Promise<Jwk> {
    const find = () => keys?.keys.find((key) => key.kty === "RSA" && (!kid || key.kid === kid));
    // Keys rotate: an unknown key id means fetching them again, at most once a minute.
    if (!find() && (!keys || now() - keys.at > 60_000)) {
      const { jwks_uri } = await discover();
      const set = await getJson<{ keys?: Jwk[] }>("its signing keys", jwks_uri);
      keys = { at: now(), keys: set.keys ?? [] };
    }
    const key = find();
    if (!key)
      throw new HttpError(401, "unauthorized", "The ID token is signed with an unknown key.");
    return key;
  }

  /** Checks the ID token's signature and claims; returns the claims. */
  async function verifyIdToken(idToken: string, nonce: string): Promise<Record<string, unknown>> {
    const [headerPart, payloadPart, signaturePart] = idToken.split(".");
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = decodePart(headerPart);
      claims = decodePart(payloadPart);
    } catch {
      throw new HttpError(
        401,
        "unauthorized",
        "The sign-in provider sent an ID token that is not a JWT.",
      );
    }
    if (header.alg !== "RS256" || !signaturePart) {
      throw new HttpError(
        401,
        "unauthorized",
        `The ID token is signed with ${String(header.alg)}, not RS256.`,
      );
    }
    const key = await keyFor(typeof header.kid === "string" ? header.kid : undefined);
    const valid = verify(
      "RSA-SHA256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(signaturePart, "base64url"),
    );
    if (!valid)
      throw new HttpError(401, "unauthorized", "The ID token's signature does not match.");

    const seconds = now() / 1000;
    const audience = claims.aud;
    const audiences = Array.isArray(audience) ? audience : [audience];
    const problems = [
      trimSlash(String(claims.iss)) !== issuer && `issued by ${String(claims.iss)}, not ${issuer}`,
      !audiences.includes(options.clientId) &&
        `meant for ${String(audience)}, not this application`,
      (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS < seconds) && "expired",
      typeof claims.nbf === "number" && claims.nbf - SKEW_SECONDS > seconds && "not valid yet",
      claims.nonce !== nonce && "from another sign-in (nonce)",
    ].filter(Boolean);
    if (problems.length > 0) {
      throw new HttpError(401, "unauthorized", `The ID token is ${problems.join(", ")}.`);
    }
    return claims;
  }

  return {
    async config() {
      const { authorization_endpoint } = await discover();
      return { authorizationEndpoint: authorization_endpoint, clientId: options.clientId, scope };
    },

    async userInfo(accessToken: string, subject: string) {
      const { userinfo_endpoint: endpoint } = await discover();
      if (!endpoint || URL.parse(endpoint)?.protocol !== "https:")
        throw new Error("Missing UserInfo endpoint.");
      const info = await getJson<Record<string, unknown>>("UserInfo", endpoint, {
        headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" },
      });
      if (info.sub !== subject) throw new Error("Wrong UserInfo subject.");
      return info;
    },

    async exchange(input: OidcLoginRequest) {
      const { token_endpoint } = await discover();
      const started = now();
      const tokens = await getJson<{
        id_token?: unknown;
        access_token?: unknown;
        token_type?: unknown;
        expires_in?: unknown;
      }>("the sign-in code", token_endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: options.clientId,
          code: input.code,
          code_verifier: input.codeVerifier,
          redirect_uri: input.redirectUri,
        }).toString(),
      });
      if (typeof tokens.id_token !== "string") {
        throw new HttpError(
          502,
          "idp_unreachable",
          "The sign-in provider sent no ID token. Is openid among the scopes?",
        );
      }
      const claims = await verifyIdToken(tokens.id_token, input.nonce);
      return { claims, tokens, idToken: tokens.id_token, started };
    },
  };
}

export function createOidcSignIn(options: OidcSignInOptions): OidcSignIn {
  const allowedGroups = new Set(options.allowedGroups.map((group) => group.toLowerCase()));
  const scope = ["openid", "profile", "email", ...(allowedGroups.size > 0 ? ["groups"] : [])].join(
    " ",
  );

  const { redirectUri } = options;
  const provider = createOidcProvider(options, scope);
  async function config(): Promise<OidcConfig> {
    const target = await provider.config();
    if (!redirectUri) return target;
    // The page trusts messages from this origin.
    if (new URL(target.authorizationEndpoint).origin !== new URL(options.issuer).origin)
      throw new HttpError(502, "idp_unreachable", "Invalid sign-in provider configuration.");
    return { ...target, redirectUri };
  }
  async function userFor(claims: Record<string, unknown>): Promise<User> {
    const username = stringClaim(claims, "preferred_username");
    const email = (
      stringClaim(claims, "email") ??
      (username?.includes("@") ? username : undefined) ??
      stringClaim(claims, "upn")
    )?.toLowerCase();
    if (!email) {
      throw new HttpError(
        403,
        "signup_not_allowed",
        "The sign-in provider did not say what your email address is. Ask its administrator to add the email scope to this application.",
      );
    }
    const displayName = stringClaim(claims, "name") ?? email;

    if (allowedGroups.size > 0) {
      const groups = Array.isArray(claims.groups) ? claims.groups : [];
      if (
        !groups.some((group) => typeof group === "string" && allowedGroups.has(group.toLowerCase()))
      ) {
        throw new HttpError(
          403,
          "signup_not_allowed",
          `${email} is not in a group that may use this factory. Ask its operator to add you.`,
        );
      }
    }

    const existing = await options.store.findUserByEmail(email);
    if (existing) {
      return options.store.upsertUser({
        email: existing.email,
        displayName: existing.displayName || displayName,
        isAdmin: existing.isAdmin,
        scmLogins: existing.scmLogins,
      });
    }
    if (
      allowedGroups.size === 0 &&
      options.signup.mode !== "open" &&
      !options.signup.allow.has(email)
    ) {
      throw new HttpError(
        403,
        "signup_not_allowed",
        `${email} is not on the list of people who can use this factory. Ask its operator to add you.`,
      );
    }
    return options.store.upsertUser({ email, displayName, isAdmin: false, scmLogins: {} });
  }

  return {
    config,
    async signInWithCode(input) {
      if (redirectUri && input.redirectUri !== redirectUri)
        throw new HttpError(
          400,
          "invalid_request",
          "That sign-in was meant for another address. Reload the page and sign in again.",
        );
      const { claims } = await provider.exchange(input);
      const user = await userFor(claims);
      const token = generateToken();
      await options.store.createApiToken({
        userId: user.id,
        name: "oidc sign-in",
        signedIn: true,
        tokenHash: hashToken(token),
      });
      return {
        token,
        user: { id: user.id, email: user.email, displayName: user.displayName },
        login: user.email,
      };
    },
  };
}

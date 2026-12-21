import { generateKeyPairSync, sign } from "node:crypto";

export const ISSUER = "https://idp.example.test/oauth2/default";
export const CLIENT_ID = "spa-client";
export const NOW = 1_700_000_000_000;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" };

export function idToken(claims: Record<string, unknown>, kid = "key-1"): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = encode({ alg: "RS256", kid, typ: "JWT" });
  const body = encode({
    iss: ISSUER,
    aud: CLIENT_ID,
    iat: NOW / 1000,
    exp: NOW / 1000 + 3600,
    sub: "00u1",
    ...claims,
  });
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}

/**
 * The provider: discovery, keys, and a token endpoint that answers each code with
 * the ID token registered for it.
 */
export function fakeProvider() {
  const codes = new Map<string, string>();
  const tokenRequests: URLSearchParams[] = [];
  const providerFetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/v1/authorize`,
        token_endpoint: `${ISSUER}/v1/token`,
        jwks_uri: `${ISSUER}/v1/keys`,
      });
    }
    if (url === `${ISSUER}/v1/keys`) return Response.json({ keys: [jwk] });
    if (url === `${ISSUER}/v1/token`) {
      const body = new URLSearchParams(init?.body as string);
      tokenRequests.push(body);
      const token = codes.get(body.get("code") ?? "");
      return token
        ? Response.json({
            id_token: token,
            access_token: "provider-access",
            token_type: "Bearer",
            expires_in: 1000,
          })
        : Response.json(
            { error: "invalid_grant", error_description: "The authorization code is invalid." },
            { status: 400 },
          );
    }
    return new Response("not found", { status: 404 });
  };
  return { codes, tokenRequests, fetch: providerFetch };
}

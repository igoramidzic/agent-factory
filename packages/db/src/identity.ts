import { metadataFetch } from "./pool";

const ACCOUNT =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default";
const FLAVOR = { headers: { "Metadata-Flavor": "Google" } };

async function ask(
  fetchImpl: typeof globalThis.fetch,
  path: string,
  what: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(`${ACCOUNT}/${path}`, FLAVOR);
  } catch (error) {
    throw new Error(
      `Could not reach the Google Cloud metadata server for ${what}: ${(error as Error).message}. It exists only on Google Cloud; elsewhere, set AF_RUNNER_TOKEN on the service and the runner.`,
      { cause: error },
    );
  }
  const body = (await response.text()).trim();
  if (!response.ok || !body) {
    throw new Error(`The metadata server refused ${what}: HTTP ${response.status}.`);
  }
  return body;
}

/** The address of the service account this process runs as. */
export function gcpServiceAccountEmail(
  fetchImpl: typeof globalThis.fetch = metadataFetch,
): Promise<string> {
  return ask(fetchImpl, "email", "the service account's address");
}

/**
 * A token, signed by Google, that says which service account this process runs as,
 * for a receiver that expects `audience`. Asked for again shortly before it expires.
 */
export function gcpIdentityToken(
  audience: string,
  fetchImpl: typeof globalThis.fetch = metadataFetch,
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
    const token = await ask(
      fetchImpl,
      `identity?audience=${encodeURIComponent(audience)}&format=full`,
      "an identity token",
    );
    let expiresAt = 0;
    try {
      const claims = JSON.parse(
        Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
      ) as { exp?: unknown };
      if (typeof claims.exp === "number") expiresAt = claims.exp * 1000;
    } catch {
      throw new Error("The metadata server answered with something that is not a token.");
    }
    cached = { token, expiresAt };
    return token;
  };
}

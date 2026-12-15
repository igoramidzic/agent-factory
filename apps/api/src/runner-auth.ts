/**
 * Who may use the runner API (runner-api.ts): whoever has the shared secret, or the
 * one Google service account runners run as, shown by an identity token from Google.
 */

import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import { RUNNER_AUDIENCE } from "@af/core";
import { HttpError } from "./errors";

export interface RunnerAuth {
  /** Throws an HttpError that says why when `token` is not a runner's. */
  check(token: string | undefined): Promise<void>;
  /** Fetches what `check` will need, so that a fault shows at start. Says who is let in. */
  prepare(): Promise<string>;
}

const refused = (why: string) => new HttpError(401, "unauthorized", why);
const digest = (value: string) => createHash("sha256").update(value).digest();

export function createSecretRunnerAuth(secret: string): RunnerAuth {
  const expected = digest(secret);
  return {
    async check(token) {
      if (!token || !timingSafeEqual(digest(token), expected)) {
        throw refused(
          "Not a runner's token: AF_RUNNER_TOKEN must be the same on the service and the runner.",
        );
      }
    },
    prepare: () => Promise.resolve("whoever has AF_RUNNER_TOKEN"),
  };
}

const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const SKEW_SECONDS = 60;

interface Jwk extends JsonWebKey {
  kid?: string;
  kty?: string;
}

export interface GoogleRunnerAuthOptions {
  /** The address of the service account runners run as. */
  account: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
}

export function createGoogleRunnerAuth(options: GoogleRunnerAuthOptions): RunnerAuth {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;

  let account: string | undefined;
  const expectedAccount = async () => (account ??= (await options.account()).toLowerCase());

  let keys: { at: number; keys: Jwk[] } | undefined;
  async function fetchKeys(): Promise<void> {
    try {
      const response = await doFetch(KEYS_URL, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { keys?: Jwk[] };
      keys = { at: now(), keys: body.keys ?? [] };
    } catch (error) {
      throw new HttpError(
        503,
        "keys_unreachable",
        `The service could not get Google's public keys from ${KEYS_URL} to check a runner's identity: ${error instanceof Error ? error.message : String(error)}. Let the service reach that address, or set AF_RUNNER_TOKEN on the service and the runner.`,
      );
    }
  }
  async function keyFor(kid: unknown): Promise<Jwk> {
    const find = () => keys?.keys.find((key) => key.kty === "RSA" && key.kid === kid);
    // Keys rotate: an unknown one means asking again, at most once a minute.
    if (!find() && (!keys || now() - keys.at > 60_000)) await fetchKeys();
    const key = find();
    if (!key) throw refused("The runner's identity token is signed with an unknown key.");
    return key;
  }

  const decode = (part: string | undefined): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));
      if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
    } catch {
      // Said below.
    }
    throw refused("The runner sent something that is not an identity token.");
  };

  return {
    async prepare() {
      const email = await expectedAccount();
      await fetchKeys();
      return email;
    },
    async check(token) {
      if (!token) throw refused("No runner token.");
      const [head, body, signature] = token.split(".");
      const header = decode(head);
      const claims = decode(body);
      if (header.alg !== "RS256" || !signature) {
        throw refused("The runner's identity token is not signed with RS256.");
      }
      const key = await keyFor(header.kid);
      const valid = verify(
        "RSA-SHA256",
        Buffer.from(`${head}.${body}`),
        createPublicKey({ key, format: "jwk" }),
        Buffer.from(signature, "base64url"),
      );
      if (!valid) throw refused("The signature of the runner's identity token does not match.");

      const seconds = now() / 1000;
      if (!ISSUERS.includes(String(claims.iss)) || claims.aud !== RUNNER_AUDIENCE) {
        throw refused("The runner's identity token is not Google's, or is meant for someone else.");
      }
      if (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS < seconds) {
        throw refused("The runner's identity token has expired.");
      }
      const expected = await expectedAccount();
      const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "nobody";
      if (email !== expected || claims.email_verified !== true) {
        throw new HttpError(
          403,
          "wrong_account",
          `The runner runs as ${email}, and this service takes runners that run as ${expected}. Give the job that service account, or set AF_RUNNER_SERVICE_ACCOUNT on the service.`,
        );
      }
    },
  };
}

import http from "node:http";
import pg from "pg";

export interface PoolOptions {
  /**
   * Where the password comes from. `password`: the database URL, as usual.
   * `gcp-iam`: there is none; each new connection signs in as the Google Cloud
   * service account this process runs as, with a short-lived access token from the
   * metadata server (Cloud SQL IAM database authentication). The URL then names
   * the IAM user (the service account's address without `.gserviceaccount.com`).
   */
  auth?: "password" | "gcp-iam";
  /**
   * The schema every connection works in, instead of `public`: for a database
   * shared with other applications. `migrate` creates it when it is missing.
   */
  schema?: string | undefined;
  /**
   * With `gcp-iam`: these replace the same parts of the URL, for a platform that
   * hands them over one by one. `host` is an address or a socket directory such
   * as `/cloudsql/<connection name>`.
   */
  host?: string | undefined;
  user?: string | undefined;
  database?: string | undefined;
  /** Connections at the same time. The server counts those of every application. */
  max?: number;
  /** Refuses to change anything, whatever the user may do. */
  readOnly?: boolean;
  /** Replaces the HTTP client that asks for the token; for tests. */
  fetch?: typeof globalThis.fetch;
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;
const TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

/**
 * The metadata server is on the machine's own link, never behind a proxy. An
 * agent of its own keeps the request off one, whatever the proxy variables or
 * NODE_USE_ENV_PROXY say about `fetch` and the default agents.
 */
const direct = new http.Agent();
export const metadataFetch: typeof globalThis.fetch = (input) =>
  new Promise((resolve, reject) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const request = http.get(
      url,
      { agent: direct, headers: { "Metadata-Flavor": "Google" }, timeout: 10_000 },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 500 })),
        );
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error("timed out after 10 s")));
    request.on("error", reject);
  });

/** The service account's access token, asked for again shortly before it expires. */
export function gcpAccessToken(
  fetchImpl: typeof globalThis.fetch = metadataFetch,
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
    let response: Response;
    try {
      response = await fetchImpl(TOKEN_URL, { headers: { "Metadata-Flavor": "Google" } });
    } catch (error) {
      throw new Error(
        `Could not reach the Google Cloud metadata server for an access token: ${(error as Error).message}. Signing in as the service account works only on Google Cloud.`,
        { cause: error },
      );
    }
    if (!response.ok) {
      throw new Error(`The metadata server refused an access token: HTTP ${response.status}.`);
    }
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string" || body.access_token === "") {
      throw new Error("The metadata server answered without an access token.");
    }
    const lifetime = typeof body.expires_in === "number" ? body.expires_in : 300;
    cached = { token: body.access_token, expiresAt: Date.now() + lifetime * 1000 };
    return cached.token;
  };
}

/**
 * The parts of a database URL, for a connection whose password is not in it. A
 * `host` parameter wins over the URL's own host, which is how a Unix socket
 * directory is written: `postgres://user@localhost/db?host=/cloudsql/project:region:instance`.
 */
export function parseDatabaseUrl(databaseUrl: string): {
  user: string;
  host: string;
  port: number;
  database: string;
} {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a URL.");
  }
  const user = decodeURIComponent(url.username);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!user || !database) {
    throw new Error("DATABASE_URL needs a user and a database name: postgres://user@host/database");
  }
  return {
    user,
    host: url.searchParams.get("host") ?? (decodeURIComponent(url.hostname) || "localhost"),
    port: url.port ? Number(url.port) : 5432,
    database,
  };
}

export function createPool(databaseUrl: string, options: PoolOptions = {}): pg.Pool {
  if (options.schema !== undefined && !SCHEMA_NAME.test(options.schema)) {
    throw new Error(
      `"${options.schema}" is not a usable schema name: lower-case letters, digits and underscores, not starting with a digit.`,
    );
  }
  // Startup parameters, so they hold for every connection without a query of its own.
  const session = [
    ...(options.schema ? [`-c search_path=${options.schema}`] : []),
    ...(options.readOnly ? ["-c default_transaction_read_only=on"] : []),
  ];
  const common = {
    ...(options.max && { max: options.max }),
    ...(session.length > 0 && { options: session.join(" ") }),
  };
  const parts = { host: options.host, user: options.user, database: options.database };
  const given = Object.fromEntries(Object.entries(parts).filter(([, value]) => value));
  if (options.auth !== "gcp-iam" && Object.keys(given).length > 0) {
    throw new Error(
      "AF_DB_HOST, AF_DB_USER and AF_DB_NAME are for AF_DB_AUTH=gcp-iam. With a password, put them in DATABASE_URL.",
    );
  }
  const pool =
    options.auth === "gcp-iam"
      ? // Field by field: given a URL as well, the driver would take the (absent) password from it.
        new pg.Pool({
          ...parseDatabaseUrl(databaseUrl),
          ...given,
          password: gcpAccessToken(options.fetch),
          ...common,
        })
      : new pg.Pool({ connectionString: databaseUrl, ...common });
  // An idle client dying (server restart) must not crash the process; the pool replaces it.
  pool.on("error", () => undefined);
  return pool;
}

/** The pool options a factory's environment asks for. */
export function poolOptions(env: {
  AF_DB_AUTH: "password" | "gcp-iam";
  AF_DB_SCHEMA?: string | undefined;
  AF_DB_HOST?: string | undefined;
  AF_DB_USER?: string | undefined;
  AF_DB_NAME?: string | undefined;
}): PoolOptions {
  return {
    auth: env.AF_DB_AUTH,
    schema: env.AF_DB_SCHEMA,
    host: env.AF_DB_HOST,
    user: env.AF_DB_USER,
    database: env.AF_DB_NAME,
  };
}

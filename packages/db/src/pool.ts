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
  /** Replaces the HTTP client that asks for the token; for tests. */
  fetch?: typeof globalThis.fetch;
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;
const TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

/** The service account's access token, asked for again shortly before it expires. */
export function gcpAccessToken(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
    let response: Response;
    try {
      response = await fetchImpl(TOKEN_URL, { headers: { "Metadata-Flavor": "Google" } });
    } catch (error) {
      throw new Error(
        `Could not reach the Google Cloud metadata server for a database token: ${(error as Error).message}. AF_DB_AUTH=gcp-iam works only on Google Cloud, and the metadata server must not go through a proxy (NO_PROXY).`,
        { cause: error },
      );
    }
    if (!response.ok) {
      throw new Error(`The metadata server refused a database token: HTTP ${response.status}.`);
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
  // A startup parameter, so it holds for every connection without a query of its own.
  const session = options.schema ? { options: `-c search_path=${options.schema}` } : {};
  const pool =
    options.auth === "gcp-iam"
      ? // Field by field: given a URL as well, the driver would take the (absent) password from it.
        new pg.Pool({
          ...parseDatabaseUrl(databaseUrl),
          password: gcpAccessToken(options.fetch),
          ...session,
        })
      : new pg.Pool({ connectionString: databaseUrl, ...session });
  // An idle client dying (server restart) must not crash the process; the pool replaces it.
  pool.on("error", () => undefined);
  return pool;
}

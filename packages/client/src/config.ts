import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createClient } from "./client";
import { ApiError, ConfigError } from "./errors";

declare const __AF_DEFAULT_API_URL__: string | undefined;

/**
 * Where a client goes when nothing says otherwise. A published build of the CLI
 * has its service's address compiled in (see apps/cli/tsup.config.ts); run from
 * source, it is the local API.
 */
export const DEFAULT_API_URL =
  typeof __AF_DEFAULT_API_URL__ === "string" && __AF_DEFAULT_API_URL__
    ? __AF_DEFAULT_API_URL__
    : "http://127.0.0.1:8080";

export interface StoredConfig {
  apiUrl?: string;
  token?: string;
}

export interface ResolveOptions {
  apiUrl?: string | undefined;
  token?: string | undefined;
  /** Defaults to `process.env`; injectable so tests do not touch the real environment. */
  env?: Record<string, string | undefined>;
  /** Defaults to `defaultConfigPath()`. */
  configPath?: string;
}

export interface ResolvedConfig {
  baseUrl: string;
  token: string | undefined;
}

export function defaultConfigPath(): string {
  return path.join(homedir(), ".config", "agent-factory", "config.json");
}

/** A missing or unreadable file is not an error: env vars alone are a valid setup. */
export async function readConfigFile(configPath = defaultConfigPath()): Promise<StoredConfig> {
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${configPath} is not valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const record = parsed as Record<string, unknown>;
  const result: StoredConfig = {};
  if (typeof record["apiUrl"] === "string" && record["apiUrl"]) result.apiUrl = record["apiUrl"];
  if (typeof record["token"] === "string" && record["token"]) result.token = record["token"];
  return result;
}

/** The file holds a bearer token, so it is created 0600 inside a 0700 directory. */
export async function writeConfigFile(
  config: Required<StoredConfig>,
  configPath = defaultConfigPath(),
): Promise<string> {
  await mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // `mode` only applies when the file is created; tighten a pre-existing file too.
  await chmod(configPath, 0o600);
  return configPath;
}

/** Order: explicit options, then AF_API_URL / AF_API_TOKEN, then the config file. */
/** Forgets the saved token and keeps the API URL. Returns whether there was one. */
export async function clearToken(configPath = defaultConfigPath()): Promise<boolean> {
  const file = await readConfigFile(configPath);
  if (!file.token) return false;
  await writeFile(configPath, `${JSON.stringify({ apiUrl: file.apiUrl }, null, 2)}\n`, {
    mode: 0o600,
  });
  return true;
}

export async function resolveConfig(options: ResolveOptions = {}): Promise<ResolvedConfig> {
  const env = options.env ?? process.env;
  const file = await readConfigFile(options.configPath);
  const baseUrl = options.apiUrl || env["AF_API_URL"] || file.apiUrl || DEFAULT_API_URL;
  const token = options.token || env["AF_API_TOKEN"] || file.token || undefined;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

/** Like `resolveConfig`, but fails with an actionable message when there is no token. */
export async function resolveCredentials(
  options: ResolveOptions = {},
): Promise<{ baseUrl: string; token: string }> {
  const { baseUrl, token } = await resolveConfig(options);
  if (!token) {
    throw new ConfigError("Not signed in. Run `af login`, or set AF_API_TOKEN.");
  }
  return { baseUrl, token };
}

/**
 * What a client connects with. With a token, that token. Without one it asks the
 * API whether it wants one at all: a factory on this machine with local auth
 * answers without, and the connection then has no token.
 */
export async function resolveConnection(
  options: ResolveOptions & { fetch?: typeof fetch } = {},
): Promise<{ baseUrl: string; token: string | undefined }> {
  const { baseUrl, token } = await resolveConfig(options);
  if (token) return { baseUrl, token };
  try {
    await createClient({ baseUrl, ...(options.fetch ? { fetch: options.fetch } : {}) }).me();
    return { baseUrl, token: undefined };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) {
      throw new ConfigError("Not signed in. Run `af login`, or set AF_API_TOKEN.");
    }
    if (error.code === "network_error") {
      throw new ConfigError(
        `Not signed in, and nothing answers at ${baseUrl}. Start the factory there, or run \`af login\`.`,
      );
    }
    throw error;
  }
}

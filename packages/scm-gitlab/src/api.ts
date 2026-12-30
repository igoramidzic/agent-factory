/** GitLab's REST and GraphQL APIs with one access token. */

export class ScmError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ScmError";
    this.status = status;
  }
}

export interface GitLabApiOptions {
  /** The instance: `https://gitlab.com`, or a self-managed one, with its path if it has one. */
  url: string;
  token: string;
  fetch?: typeof fetch;
  /**
   * Makes each call: when it may, and again if need be. Every `send` has the call's whole time
   * limit. Without it a call is made once, right away.
   */
  attempt?: (
    send: () => Promise<Response>,
    /** `signal`: the caller's own, so that no wait outlasts it. */
    call: { method: string; path: string; signal?: AbortSignal },
  ) => Promise<Response>;
}

export interface GitLabApi {
  /** The instance, without a trailing slash. */
  readonly instance: string;
  readonly apiBase: string;
  /**
   * One REST v4 call, or a POST to /graphql for a GraphQL query.
   * `what` goes into the error: "getRepo failed for group/app". Throws
   * ScmError, with the HTTP status when GitLab answered.
   */
  request<T>(
    what: string,
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T>;
}

/** What a project says of the account's own access to it. */
export interface Permissions {
  project_access?: { access_level: number } | null;
  group_access?: { access_level: number } | null;
}
/** The higher of the two. 20 is a Reporter, 30 a Developer. */
export const accessLevel = (permissions?: Permissions) =>
  Math.max(
    permissions?.project_access?.access_level ?? 0,
    permissions?.group_access?.access_level ?? 0,
  );

/** What an answer holds, or nothing once that is longer than the limit in bytes. */
export async function bodyWithin(body: ReadableStream<Uint8Array>, limit: number) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  // Leaving the loop also stops the download.
  for await (const chunk of body) {
    length += chunk.length;
    if (length > limit) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function describeBody(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const record = body as Record<string, unknown>;
  const detail = record.message ?? record.error_description ?? record.error;
  if (detail === undefined) return "";
  return typeof detail === "string" ? detail : JSON.stringify(detail);
}

/** Why a request never got an answer, with the system's own error code when there is one. */
function describeFailure(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (!(cause instanceof Error)) return String(cause);
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" && !cause.message.includes(code)
    ? `${code}: ${cause.message}`
    : cause.message;
}

export function createGitLabApi(options: GitLabApiOptions): GitLabApi {
  const instance = options.url.replace(/\/+$/, "");
  const apiBase = `${instance}/api/v4`;
  const doFetch = options.fetch ?? fetch;
  const attempt = options.attempt ?? ((send) => send());

  return {
    instance,
    apiBase,
    async request<T>(
      what: string,
      method: string,
      path: string,
      body?: Record<string, unknown>,
    ): Promise<T> {
      const send = async () => {
        try {
          const base = path === "/graphql" ? `${instance}/api` : apiBase;
          return await doFetch(`${base}${path}`, {
            method,
            // A call GitLab never answers must not hold up the task, or the page, for good.
            signal: AbortSignal.timeout(60_000),
            headers: {
              Accept: "application/json",
              // Bearer works for every kind of GitLab token; PRIVATE-TOKEN not for OAuth ones.
              Authorization: `Bearer ${options.token}`,
              ...(body ? { "Content-Type": "application/json" } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
        } catch (error) {
          throw new ScmError(
            `GitLab ${what}: could not reach ${apiBase} (${describeFailure(error)}).`,
            undefined,
            { cause: error },
          );
        }
      };
      const response = await attempt(send, { method, path });
      // What a deletion is answered with.
      if (response.status === 204) return undefined as T;
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }
      if (!response.ok) {
        const detail = describeBody(parsed);
        const hint = /fine-grained/i.test(detail)
          ? " Edit the token in GitLab and add that permission."
          : response.status === 401
            ? " Check GITLAB_TOKEN: it must be valid and have the api scope."
            : response.status === 403
              ? " The token's user needs the Developer role on the project, and the token the api scope."
              : "";
        throw new ScmError(
          `GitLab ${what}: ${detail.replace(/\.+$/, "") || `HTTP ${response.status}`}.${hint}`,
          response.status,
        );
      }
      if (parsed === undefined) {
        // A sign-in page or a proxy's answer, not the API.
        throw new ScmError(
          `GitLab ${what}: ${apiBase} did not answer with JSON. Check AF_SCM_GITLAB_URL.`,
          response.status,
        );
      }
      return parsed as T;
    },
  };
}

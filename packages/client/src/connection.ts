import { API_PREFIX, errorResponseSchema } from "@af/core/api-contract";
import { ApiError, isAbortError } from "./errors";

export interface ConnectionOptions {
  baseUrl: string;
  /** Not needed for signing in, nor when the API runs with local auth. */
  token?: string | undefined;
  /** Injectable for tests and proxies. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** How both clients reach the API: its addresses, and requests that fail as an ApiError. */
export function connect(options: ConnectionOptions) {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;

  return {
    url: (route: string, query?: Record<string, string | number | undefined>): string => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(query ?? {})) {
        if (value !== undefined) search.set(key, String(value));
      }
      const qs = search.toString();
      return `${baseUrl}${API_PREFIX}${route}${qs ? `?${qs}` : ""}`;
    },

    send: async (
      target: string,
      init: RequestInit & { headers: Record<string, string> },
    ): Promise<Response> => {
      let response: Response;
      try {
        response = await doFetch(target, {
          ...init,
          headers: {
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
            ...init.headers,
          },
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
        throw new ApiError(
          0,
          "network_error",
          `Cannot reach the Agent Factory API at ${baseUrl}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
      if (!response.ok) throw await toApiError(response);
      return response;
    },
  };
}

async function toApiError(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = errorResponseSchema.safeParse(JSON.parse(text));
    if (parsed.success) {
      return new ApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Not JSON (a proxy's HTML error page, for instance); fall through.
  }
  const snippet = text.trim().slice(0, 200);
  return new ApiError(
    response.status,
    "http_error",
    `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${snippet ? `: ${snippet}` : ""}`,
  );
}

/**
 * The web app on Cloudflare: static files from the build, and /v1 passed on to the
 * Agent Factory API. The browser then talks to one origin only, so the API needs no
 * CORS and never has to know where its web app lives.
 */

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** Where the API is, e.g. https://agent-factory.fly.dev. */
  AF_API_URL?: string;
}

const API_PATHS = /^\/(v1\/|healthz$)/;

function problem(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!API_PATHS.test(url.pathname)) return env.ASSETS.fetch(request);

    if (!env.AF_API_URL) {
      return problem(
        503,
        "not_configured",
        "This web app has no API to talk to: AF_API_URL is not set.",
      );
    }
    const target = new URL(url.pathname + url.search, env.AF_API_URL);
    const headers = new Headers(request.headers);
    headers.delete("host");
    // The API limits sign-in attempts per caller; tell it who the caller is.
    const caller = request.headers.get("cf-connecting-ip");
    if (caller) headers.set("x-forwarded-for", caller);
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    try {
      // The response is handed back as it arrives, so event streams stay live.
      return await fetch(target, {
        method: request.method,
        headers,
        ...(hasBody && { body: request.body }),
        redirect: "manual",
      });
    } catch {
      return problem(502, "api_unreachable", "The Agent Factory API cannot be reached.");
    }
  },
};

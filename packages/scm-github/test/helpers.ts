export interface Recorded {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Reply =
  { status?: number; json: unknown } | ((req: Recorded) => { status?: number; json: unknown });

/** A fake fetch that records every request and answers from `routes` ("METHOD /path"). */
export function fakeFetch(routes: Record<string, Reply | Reply[]>) {
  const requests: Recorded[] = [];
  const counters = new Map<string, number>();
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const req: Recorded = { method, path: url.pathname + url.search, body, headers };
    requests.push(req);
    const key = `${method} ${url.pathname}`;
    let reply = routes[key];
    if (Array.isArray(reply)) {
      const n = counters.get(key) ?? 0;
      counters.set(key, n + 1);
      reply = reply[Math.min(n, reply.length - 1)];
    }
    if (!reply) reply = { status: 404, json: { message: `no route for ${key}` } };
    const { status = 200, json } = typeof reply === "function" ? reply(req) : reply;
    return new Response(JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, requests };
}

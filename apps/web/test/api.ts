import { vi } from "vitest";

/**
 * Answers the whole app over HTTP. `routes` says what each path does, on top of a signed-in start
 * with no chats and no repositories. Anything else is not found.
 */
export function stubApi(routes: Record<string, (options?: RequestInit) => Response>) {
  const answers: typeof routes = {
    "/v1/tasks/stream": () =>
      new Response('data: {"kind":"sync"}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
    "/v1/tasks": () => Response.json({ tasks: [] }),
    "/v1/catalog": () => Response.json({ tlas: [] }),
    ...routes,
  };
  const api = vi.fn<typeof fetch>(async (url, options) => {
    const [path] = (url instanceof Request ? url.url : url.toString()).split("?");
    return answers[path!]?.(options) ?? new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", api);
  return api;
}

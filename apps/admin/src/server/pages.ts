/** The pages themselves: as they were built, or straight from their source while they are developed. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";

const root = fileURLToPath(new URL("../..", import.meta.url));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** Nothing from elsewhere is loaded, and no other site can show these pages in a frame. */
const PAGE_POLICY = [
  "default-src 'self'",
  // Menus and dialogs bring their own.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Takes less than a second, so that the pages always fit the server that hands them out. */
export async function buildPages(): Promise<void> {
  const { build } = await import("vite");
  await build({ root, logLevel: "warn" });
}

/** Hands out the built pages. They are few and small, so all of them are read at the start. */
export function serveBuiltPages(app: FastifyInstance, folder = join(root, "dist")): void {
  const files = new Map(
    (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }) : [])
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return ["/" + relative(folder, path).split(sep).join("/"), readFileSync(path)] as const;
      }),
  );
  app.get("/*", async ({ url }, reply) => {
    const path = url.split("?")[0]!;
    const built = path.startsWith("/assets/");
    const name = files.has(path) || built ? path : "/index.html";
    const body = files.get(name);
    if (!body)
      return reply
        .code(404)
        .type("text/plain; charset=utf-8")
        .send(built ? "There is no such file." : "The pages are not built. Run pnpm admin:web.");
    return reply
      .header("Content-Security-Policy", PAGE_POLICY)
      .header("Cache-Control", built ? "public, max-age=31536000, immutable" : "no-cache")
      .type(TYPES[extname(name)] ?? "application/octet-stream")
      .send(body);
  });
}

/** Lets Vite answer in place of the built pages, which then change as their source does. */
export async function serveSource(app: FastifyInstance): Promise<void> {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root,
    server: { middlewareMode: true, hmr: { server: app.server } },
  });
  // The connections that tell open pages about changes would keep the server from ending.
  app.addHook("preClose", () => vite.close());
  app.get("/*", (request, reply) => {
    reply.hijack();
    vite.middlewares(request.raw, reply.raw);
  });
}

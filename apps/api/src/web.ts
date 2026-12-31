/**
 * The built web app, served by the API itself: for a deployment that is one
 * service on one port. Elsewhere a static host does this and passes /v1 on.
 */

import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

export interface WebFile {
  body: Buffer;
  type: string;
  /** Build output with a content hash in its name never changes; the page itself does. */
  cacheControl: string;
}

export interface WebApp {
  /** The file for a URL path, the page itself for a route of the app, or null. */
  find(urlPath: string): Promise<WebFile | null>;
}

/** `agent-factory`, `/agent-factory` or `/agent-factory/` -> `/agent-factory/`. */
export function normalizeBasePath(path: string | undefined): string {
  const parts = (path ?? "").split("/").filter(Boolean);
  if (parts.some((part) => !/^[A-Za-z0-9._~-]+$/.test(part))) {
    throw new Error(`"${path}" is not a usable base path: letters, digits, "-", "_", "." and "/".`);
  }
  return parts.length > 0 ? `/${parts.join("/")}/` : "/";
}

/**
 * `basePath`: the path the app is reached under when something in front of the
 * API gives it a prefix and strips it again (a load balancer path rule). The
 * requests arriving here have no prefix; the page is told about it, so that its
 * links, its files and its API calls carry it.
 */
export function createWebApp(dir: string, basePath?: string): WebApp {
  const root = resolve(dir);
  const base = normalizeBasePath(basePath);
  let realRoot: Promise<string> | undefined;

  const read = async (relative: string): Promise<WebFile | null> => {
    const candidate = resolve(root, relative);
    if (candidate !== root && !candidate.startsWith(root + sep)) return null;
    try {
      // A link out of the directory is not followed. Without the directory both of these fail, so
      // they are awaited together: one that nobody waits for would end the service.
      const [real, base] = await Promise.all([realpath(candidate), (realRoot ??= realpath(root))]);
      if (real !== base && !real.startsWith(base + sep)) return null;
      if (!(await stat(real)).isFile()) return null;
      return {
        body: await readFile(real),
        type: TYPES[extname(real).toLowerCase()] ?? "application/octet-stream",
        cacheControl: relative.startsWith(`assets${sep}`)
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      };
    } catch {
      return null;
    }
  };

  return {
    async find(urlPath) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(urlPath.split("?")[0] ?? "/");
      } catch {
        return null;
      }
      if (decoded.includes("\0")) return null;
      const relative = join(...decoded.split("/").filter((part) => part && part !== "."));
      const file = relative && relative !== "." ? await read(relative) : null;
      if (file) return file;
      // A missing file with an extension is a missing file; anything else is a
      // route of the single-page app, which the page itself resolves.
      if (extname(decoded)) return null;
      const page = await read("index.html");
      if (!page || base === "/") return page;
      return {
        ...page,
        body: Buffer.from(
          page.body
            .toString("utf8")
            .replace(/<base href="[^"]*"\s*\/?>/, `<base href="${base}" />`),
        ),
      };
    },
  };
}

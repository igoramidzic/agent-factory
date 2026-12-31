import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createWebApp, normalizeBasePath, type WebApp } from "../src/web";

describe("the web app served by the API", () => {
  let dir: string;
  let web: WebApp;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "af-web-"));
    const dist = join(dir, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html>app</html>");
    writeFileSync(join(dist, "assets", "index-abc123.js"), "console.log(1)");
    writeFileSync(join(dir, "secret.txt"), "outside");
    symlinkSync(join(dir, "secret.txt"), join(dist, "link.txt"));
    web = createWebApp(dist);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("serves files with their type, and hashed assets as immutable", async () => {
    const asset = await web.find("/assets/index-abc123.js?v=1");
    expect(asset?.body.toString()).toBe("console.log(1)");
    expect(asset?.type).toBe("text/javascript; charset=utf-8");
    expect(asset?.cacheControl).toContain("immutable");
  });

  it("answers the app's own routes with the page, never cached", async () => {
    for (const path of ["/", "/tasks", "/tasks/123", "/c/123"]) {
      const page = await web.find(path);
      expect(page?.body.toString()).toBe("<html>app</html>");
      expect(page?.cacheControl).toBe("no-cache");
    }
  });

  it("tells the page which path it is served under", async () => {
    const dist = join(dir, "based");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), '<head><base href="/" /></head>');
    const page = await createWebApp(dist, "agent-factory").find("/c/1");
    expect(page?.body.toString()).toBe('<head><base href="/agent-factory/" /></head>');
    const plain = await createWebApp(dist).find("/");
    expect(plain?.body.toString()).toBe('<head><base href="/" /></head>');

    expect(normalizeBasePath(undefined)).toBe("/");
    expect(normalizeBasePath("/a/b/")).toBe("/a/b/");
    expect(() => normalizeBasePath('/x"><script>')).toThrow(/not a usable base path/);
  });

  it("has nothing for a missing file", async () => {
    expect(await web.find("/assets/missing.js")).toBeNull();
    expect(await web.find("/favicon.ico")).toBeNull();
  });

  it("has nothing without its directory, and leaves the service alone", async () => {
    const rejected = vi.fn();
    process.on("unhandledRejection", rejected);
    onTestFinished(() => void process.off("unhandledRejection", rejected));
    const app = createWebApp(join(tmpdir(), "af-no-such-pages"));
    expect(await app.find("/")).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(rejected).not.toHaveBeenCalled();
  });

  it("never leaves its directory", async () => {
    expect(await web.find("/../secret.txt")).toBeNull();
    expect(await web.find("/%2e%2e/secret.txt")).toBeNull();
    expect(await web.find("/..%2fsecret.txt")).toBeNull();
    expect(await web.find("/link.txt")).toBeNull();
    expect(await web.find("/%00")).toBeNull();
  });
});

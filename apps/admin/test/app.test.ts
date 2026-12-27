import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { serveBuiltPages, serveSource } from "../src/server/pages";
import { loadSettings } from "../src/server/settings";
import { adminOn } from "./server";

const NOWHERE = "postgres://af:secret@localhost:1/none";

describe("the settings", () => {
  it("open the app to this machine alone, unless they say otherwise", () => {
    expect(loadSettings({ AF_ADMIN_PORT: "", AF_ADMIN_URL: "" })).toMatchObject({
      ...{ AF_ADMIN_HOST: "127.0.0.1", AF_ADMIN_PORT: 8100 },
      ...{ AF_AUTO_REVIEW_DB_SCHEMA: "auto_review", AF_CODEBASE_INDEX_DB_SCHEMA: "codebase_index" },
    });
    expect(() => loadSettings({ AF_ADMIN_URL: "admin.example.test" })).toThrow("AF_ADMIN_URL");
    expect(() => loadSettings({ AF_ADMIN_PORT: "http" })).toThrow("AF_ADMIN_PORT");
  });
});

describe("the pages", () => {
  function built(files: Record<string, string>) {
    const folder = mkdtempSync(join(tmpdir(), "af-admin-"));
    mkdirSync(join(folder, "assets"));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
    const admin = adminOn(NOWHERE);
    onTestFinished(() => admin.close());
    serveBuiltPages(admin.app, folder);
    return (url: string, headers = {}) => admin.app.inject({ url, headers });
  }

  it("are handed out as they were built", async () => {
    const open = built({
      "index.html": "<html>",
      "assets/app-1.js": "run()",
      "favicon.svg": "<svg>",
    });
    // Each address of a page is that of the app, which finds out what to show.
    for (const url of ["/", "/index/runs?x=1", "/reviews/request/abc"]) {
      const { statusCode, body, headers } = await open(url);
      expect([statusCode, body, headers["cache-control"]]).toEqual([200, "<html>", "no-cache"]);
      expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
    const script = await open("/assets/app-1.js");
    expect(script.headers).toMatchObject({
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": expect.stringContaining("immutable") as string,
    });
    expect((await open("/favicon.svg")).headers["content-type"]).toBe("image/svg+xml");
    // A page that is still open can ask for a file of an older version.
    expect((await open("/assets/app-0.js")).statusCode).toBe(404);
    expect((await open("/", { host: "evil.test" })).statusCode).toBe(403);
  });

  it("say how to build them, if nobody did", async () => {
    const { statusCode, body } = await built({})("/");
    expect([statusCode, body]).toEqual([404, "The pages are not built. Run pnpm admin:web."]);
  });

  it("come from their source while they are developed, and let the app end", async () => {
    const admin = adminOn(NOWHERE);
    const { app } = admin;
    await serveSource(app);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const page = await (await fetch(`http://${address}/index/runs`)).text();
    expect(page).toContain("/@vite/client");
    // An open page keeps a connection, to hear of changes.
    const client = await (await fetch(`http://${address}/@vite/client`)).text();
    const token = /wsToken = "([^"]+)"/.exec(client)![1]!;
    const socket = new WebSocket(`ws://${address}/?token=${token}`, "vite-hmr");
    await new Promise((resolve) => socket.addEventListener("open", resolve));
    const gone = new Promise((resolve) => socket.addEventListener("close", resolve));
    await admin.close();
    await gone;
  }, 20_000);
});

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEmptyDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

it.skipIf(!hasTestDatabase)(
  "reaches the code host through a proxy that only .env names",
  async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    onTestFinished(drop);
    const asked: string[] = [];
    const proxy = createServer((request, response) => {
      asked.push(request.url ?? "");
      response.writeHead(502).end();
    });
    // Node asks for a tunnel, or for the whole address.
    proxy.on("connect", (request, socket) => {
      asked.push(request.url ?? "");
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void proxy.close());

    const cwd = mkdtempSync(join(tmpdir(), "af-index-"));
    onTestFinished(() => rmSync(cwd, { recursive: true }));
    writeFileSync(
      join(cwd, ".env"),
      `HTTP_PROXY=http://127.0.0.1:${(proxy.address() as AddressInfo).port}\n`,
    );
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), main], {
      cwd,
      env: {
        ...{ PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: databaseUrl },
        AF_SCM_GITLAB_URL: "http://gitlab.invalid",
        ...{ AF_CODEBASE_INDEX_GITLAB: "acme", AF_CODEBASE_INDEX_GITLAB_TOKEN: "glpat-secret" },
      },
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    let said = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (part: Buffer) => (said += part.toString()));
    const code = await new Promise((resolve) => child.once("close", resolve));

    expect(asked.join(), said).toContain("gitlab.invalid");
    // The proxy refused, so nothing was read.
    expect(code).toBe(1);
  },
  60_000,
);

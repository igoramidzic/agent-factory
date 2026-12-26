import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTask } from "@af/client/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, expect, it } from "vitest";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** The program as an MCP client starts it, for the factory at this address. */
async function start(url: string) {
  const home = await mkdtemp(join(tmpdir(), "af-mcp-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", tsx, fileURLToPath(new URL("../src/main.ts", import.meta.url))],
    env: { HOME: home, USERPROFILE: home, AF_API_URL: url },
    stderr: "pipe",
  });
  let log = "";
  transport.stderr!.on("data", (chunk: Buffer) => (log += chunk.toString()));
  const client = new Client({ name: "test", version: "0" });
  // Anything on stdout that is not a frame of the protocol ends up here.
  const errors: Error[] = [];
  client.onerror = (error) => errors.push(error);
  cleanup.push(() => client.close());
  return { client, errors, connected: client.connect(transport), log: () => log };
}

it("answers on stdout for a factory that asks for no sign-in, and logs on stderr", async () => {
  const task = makeTask({ title: "Add retries" });
  const factory = createServer((request, response) => {
    const user = { id: task.id, displayName: "Ada", email: "ada@example.com", isAdmin: true };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url === "/v1/me" ? { user } : { tasks: [task] }));
  });
  factory.listen(0, "127.0.0.1");
  await once(factory, "listening");
  cleanup.push(() => factory.close());
  const url = `http://127.0.0.1:${(factory.address() as AddressInfo).port}`;
  const { client, errors, connected, log } = await start(url);
  await connected;
  const { structuredContent } = await client.callTool({ name: "list_tasks", arguments: {} });
  expect(structuredContent).toMatchObject({ tasks: [{ title: "Add retries" }] });
  expect(errors).toEqual([]);
  expect(log()).toBe(`codi-boxes-mcp: ready (API ${url})\n`);
}, 30_000);

it("ends with the reason on stderr when there is no factory to talk to", async () => {
  const { errors, connected, log } = await start("http://127.0.0.1:1");
  await expect(connected).rejects.toThrow(/closed/i);
  expect(errors).toEqual([]);
  expect(log()).toMatch(/^codi-boxes-mcp: Not signed in, and nothing answers at .*\n$/);
}, 30_000);

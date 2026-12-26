/**
 * The service and the operator's commands as they are started for real: in processes of
 * their own, with settings, a catalog file, a database and a model provider over HTTP.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createClient, listAllEvents } from "@af/client/browser";
import { createGitFixture } from "@af/core/testing";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const source = (name: string) => fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url));

async function listen(server: Server) {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return (server.address() as AddressInfo).port;
}

/** Answers as Anthropic's API does: it reads a file, then says what is in it. */
async function modelProvider() {
  async function answer(request: IncomingMessage, response: ServerResponse) {
    const { stream, tools, messages } = (await json(request)) as {
      stream?: boolean;
      tools?: unknown[];
      messages: unknown[];
    };
    const reads = !!tools?.length && !JSON.stringify(messages).includes('"tool_result"');
    const text = stream ? "It adds up amounts." : "Explain the ledger";
    const message = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      stop_reason: reads ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    if (!stream) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ...message, content: [{ type: "text", text }] }));
      return;
    }
    const block = reads
      ? { type: "tool_use", id: "toolu_1", name: "read_file", input: {} }
      : { type: "text", text: "" };
    const delta = reads
      ? { type: "input_json_delta", partial_json: '{"path":"README.md"}' }
      : { type: "text_delta", text };
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      { type: "content_block_start", index: 0, content_block: block },
      { type: "content_block_delta", index: 0, delta },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: message.stop_reason, stop_sequence: null },
        usage: { output_tokens: 5 },
      },
      { type: "message_stop" },
    ];
    response.setHeader("content-type", "text/event-stream");
    response.end(
      events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    );
  }
  const server = createServer((request, response) => void answer(request, response));
  const port = await listen(server);
  onTestFinished(() => void server.close());
  return `http://127.0.0.1:${port}/v1`;
}

/** An empty schema, a catalog with one repository, and the settings to run with them. */
async function deployment(settings: Record<string, string>) {
  const db = await createTestDatabase();
  onTestFinished(() => db.cleanup());
  const repository = await createGitFixture({ "README.md": "# Ledger\nAdds up amounts.\n" });
  onTestFinished(() => repository.cleanup());
  // No `.env` is found from here, so the settings below are all there is.
  const cwd = await mkdtemp(join(tmpdir(), "af-service-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const catalogPath = join(cwd, "factory.yaml");
  const saveCatalog = (name: string) =>
    writeFile(
      catalogPath,
      `defaults: { scmProvider: git }
users: [{ email: ada@example.com, name: Ada }]
tlas:
  - { key: PAY, name: Payments, members: [ada@example.com], repos: [{ name: ${name}, slug: "${repository.path}" }] }
`,
    );
  await saveCatalog("ledger");
  const probe = createServer();
  const port = await listen(probe);
  await once(probe.close(), "close");
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    DATABASE_URL: db.databaseUrl,
    AF_DB_SCHEMA: "boxes",
    AF_CONFIG_PATH: catalogPath,
    AF_DATA_DIR: join(cwd, "data"),
    AF_API_PORT: String(port),
    AF_GITLAB_ENABLED: "false",
    AF_GITHUB_ENABLED: "false",
    AF_CHAT_SHELL: "false",
    AF_AUTHOR_MODEL: "anthropic:claude-opus-5-5",
    ANTHROPIC_API_KEY: "test",
    ANTHROPIC_BASE_URL: await modelProvider(),
    ...settings,
  };
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    saveCatalog,
    /** Runs one of the operator's commands and returns what it prints. */
    admin: async (...args: string[]) => {
      const command = ["--import", tsx, source("admin"), ...args];
      const { stdout } = await promisify(execFile)(process.execPath, command, { cwd, env });
      return stdout.trim();
    },
    /** Starts the service. The returned function stops it as a platform does. */
    start: async () => {
      const service = spawn(process.execPath, ["--import", tsx, source("main")], { cwd, env });
      onTestFinished(() => void service.kill("SIGKILL"));
      let output = "";
      service.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      service.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      await vi.waitFor(
        async () => {
          if (service.exitCode !== null) return;
          expect((await fetch(baseUrl + "/health")).ok).toBe(true);
        },
        { timeout: 20_000, interval: 100 },
      );
      expect(service.exitCode, output).toBeNull();
      return async () => {
        service.kill("SIGTERM");
        await once(service, "exit", { signal: AbortSignal.timeout(10_000) });
        return service.exitCode;
      };
    },
  };
}

describe.skipIf(!hasTestDatabase)("the service in its own process", { timeout: 60_000 }, () => {
  it("is set up by the operator's commands, answers a chat and stops cleanly", async () => {
    const { admin, start, baseUrl } = await deployment({ AF_AUTO_MIGRATE: "false" });

    expect(await admin("migrate")).toMatch(/^Applied: 0001_init/);
    expect(await admin("migrate")).toBe("Database is up to date.");
    expect(await admin("sync")).toMatch(/1 TLAs, 1 repos, 1 users\.$/);
    await expect(admin("token", "create", "eve@example.com")).rejects.toMatchObject({
      code: 2,
      stderr: expect.stringMatching(/^No user with email eve@example\.com\./) as string,
    });
    expect(await admin("user", "add", "eve@example.com", "--admin")).toMatch(/^Created user eve/);
    expect(await admin("user", "add", "eve@example.com", "--name", "Eve")).toMatch(/^Updated/);
    const eve = createClient({ baseUrl, token: await admin("token", "create", "eve@example.com") });
    const token = await admin("token", "create", "ada@example.com");

    const stop = await start();
    const client = createClient({ baseUrl, token });
    expect(await client.me()).toMatchObject({ user: { email: "ada@example.com" } });
    expect(await eve.me()).toMatchObject({ user: { displayName: "Eve", isAdmin: true } });
    const chat = await client.createConversation({
      requestId: randomUUID(),
      prompt: "What does the ledger do?",
      repo: "ledger",
    });
    await vi.waitFor(
      async () => expect(await client.getTask(chat.id)).toMatchObject({ status: "completed" }),
      { timeout: 20_000, interval: 100 },
    );
    const events = await listAllEvents(client, chat.id);
    expect(events.filter(({ type }) => type === "agent.tool").at(-1)).toMatchObject({
      payload: { tool: "read_file", phase: "finished", isError: false },
    });
    expect(events.at(-1)).toMatchObject({
      type: "task.completed",
      payload: { summary: "It adds up amounts." },
    });

    // An open page keeps a stream. It must not hold up a new release.
    const updates = await fetch(baseUrl + "/v1/tasks/stream", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(updates.ok).toBe(true);
    expect(await admin("token", "revoke", "ada@example.com")).toBe(
      "Revoked 1 token(s) for ada@example.com.",
    );
    await expect(client.me()).rejects.toMatchObject({ status: 401 });
    expect(await stop()).toBe(0);
  });

  it("needs no sign-in on one machine, and follows edits to the catalog file", async () => {
    const { saveCatalog, start, baseUrl } = await deployment({
      AF_PROFILE: "local",
      AF_LOCAL_USER_EMAIL: "ada@example.com",
      AF_LOCAL_USER_NAME: "Ada",
    });
    const stop = await start();
    const client = createClient({ baseUrl });
    const repositories = async () =>
      (await client.catalog()).tlas.flatMap(({ repos }) => repos.map(({ name }) => name));

    expect(await client.me()).toMatchObject({ user: { email: "ada@example.com" } });
    expect(await repositories()).toEqual(["ledger"]);
    await saveCatalog("journal");
    await vi.waitFor(async () => expect(await repositories()).toEqual(["journal"]), {
      timeout: 10_000,
      interval: 100,
    });
    expect(await stop()).toBe(0);
  });
});

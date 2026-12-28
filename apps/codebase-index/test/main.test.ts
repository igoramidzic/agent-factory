import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPool, saveChoice } from "@af/db/connection";
import { createEmptyDatabase, hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** A GitLab that refuses the token. The job would wait for one that is not there. */
async function refusing() {
  const server = createServer((_, response) => response.writeHead(401).end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Starts the job, for a GitLab that is not there unless the settings name one, and waits for its end. */
async function run(databaseUrl: string, cwd: string, settings: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), main], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATABASE_URL: databaseUrl,
      AF_SCM_GITLAB_URL: "http://gitlab.invalid",
      AF_CODEBASE_INDEX_GITLAB: "acme",
      AF_CODEBASE_INDEX_GITLAB_TOKEN: "glpat-secret",
      ...settings,
    },
  });
  onTestFinished(() => void child.kill("SIGKILL"));
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part: Buffer) => (said += part.toString()));
  const code = await new Promise((resolve) => child.once("close", resolve));
  return { code, said };
}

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
    const { code, said } = await run(databaseUrl, cwd);

    expect(asked.join(), said).toContain("gitlab.invalid");
    // The proxy refused, so nothing was read.
    expect(code).toBe(1);
  },
  60_000,
);

it.skipIf(!hasTestDatabase)(
  "lets the database users that it is told read the index, and not change it",
  async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    // One connection, so that SET ROLE holds for what comes after it.
    const owner = createPool(databaseUrl, { max: 1 });
    // Named as Cloud SQL names a service account.
    const chats = `af-test-${randomBytes(6).toString("hex")}@acme.iam`;
    await owner.query(`CREATE ROLE "${chats}"`);
    onTestFinished(async () => {
      await owner.query(`DROP OWNED BY "${chats}"`);
      await owner.query(`DROP ROLE "${chats}"`);
      await owner.end();
      await drop();
    });
    const cwd = mkdtempSync(join(tmpdir(), "af-index-"));
    onTestFinished(() => rmSync(cwd, { recursive: true }));

    const settings = { AF_SCM_GITLAB_URL: await refusing(), AF_CODEBASE_INDEX_READERS: chats };
    // Each start does it, also when it was done before.
    for (let start = 0; start < 2; start++) {
      const { said } = await run(databaseUrl, cwd, settings);
      expect(said).toContain("Could not list repositories");
    }

    await owner.query(`SET ROLE "${chats}"`);
    const { rows } = await owner.query("SELECT listed FROM codebase_index.runs");
    expect(rows).toHaveLength(2);
    await expect(owner.query("DELETE FROM codebase_index.runs")).rejects.toThrow(
      "permission denied",
    );
    // The pool gives up a connection that had an error, and the role with it.
    await owner.query(`SET ROLE "${chats}"`);
    await owner.query("UPDATE codebase_index.choice SET chosen=NULL,chosen_by='Ada'");
    await expect(owner.query("UPDATE codebase_index.choice SET settings=NULL")).rejects.toThrow(
      "permission denied",
    );
    await owner.query("RESET ROLE");
  },
  60_000,
);

it.skipIf(!hasTestDatabase)(
  "reads what somebody picked in place of what its settings name",
  async () => {
    const { databaseUrl, drop } = await createEmptyDatabase();
    const pool = createPool(databaseUrl, { schema: "codebase_index" });
    onTestFinished(async () => {
      await pool.end();
      await drop();
    });
    const cwd = mkdtempSync(join(tmpdir(), "af-index-"));
    onTestFinished(() => rmSync(cwd, { recursive: true }));

    // It makes its tables first, so that there is somewhere to pick.
    const nothing = await run(databaseUrl, cwd, { AF_CODEBASE_INDEX_GITLAB: "" });
    expect([nothing.code, nothing.said]).toEqual([1, expect.stringContaining("Nothing is chosen")]);
    const github = { names: [], except: [] };
    const chosen = { gitlab: { names: ["picked/group"], except: [] }, github };
    await saveChoice(pool, { chosen, by: null, seen: null });
    const { said } = await run(databaseUrl, cwd, { AF_SCM_GITLAB_URL: await refusing() });
    expect(said).toContain('"name":"picked/group"');
    expect(said).not.toContain('"name":"acme"');
    const { rows } = await pool.query("SELECT settings->'gitlab'->'names' AS names FROM choice");
    expect(rows).toEqual([{ names: ["acme"] }]);
  },
  60_000,
);

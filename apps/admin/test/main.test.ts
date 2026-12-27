import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasTestDatabase } from "@af/db/testing";
import { expect, it, onTestFinished } from "vitest";
import type { IndexState } from "../src/server/codebase-index/runs";
import type { Json } from "../src/web/lib/api";
import { databaseWith } from "./server";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** The app in a process group of its own, as a terminal starts it. */
async function start(env: Record<string, string>, ...args: string[]) {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), main, ...args], {
    // Away from the `.env` of this machine.
    cwd: mkdtempSync(join(tmpdir(), "af-admin-")),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    detached: true,
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part: Buffer) => (said += part.toString()));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const all = (signal: NodeJS.Signals) => process.kill(-child.pid!, signal);
  onTestFinished(() => {
    try {
      all("SIGKILL");
    } catch {
      // It has ended.
    }
  });
  await Promise.race([ended, expect.poll(() => said, { timeout: 30_000 }).toContain("Ctrl-C")]);
  const again = (signal: NodeJS.Signals) => child.kill(signal);
  return { said: () => said, ended, all, again, url: /http:\S+/.exec(said)?.[0] ?? "" };
}

it.skipIf(!hasTestDatabase)(
  "starts, and ends with the run that it started",
  async () => {
    const { databaseUrl, pools, close } = await databaseWith("index");
    onTestFinished(close);
    // A code host that takes a question and never answers keeps the run going.
    let asked = 0;
    const host = createServer(() => void asked++);
    await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void host.closeAllConnections());
    onTestFinished(() => void host.close());
    const app = await start({
      ...{ DATABASE_URL: databaseUrl, AF_ADMIN_PORT: "0" },
      ...{ AF_CODEBASE_INDEX_GITLAB: "acme", AF_CODEBASE_INDEX_GITLAB_TOKEN: "glpat-secret" },
      ...{ AF_CODEBASE_INDEX_GITHUB: "", AF_CODEBASE_INDEX_MODEL: "" },
      AF_SCM_GITLAB_URL: `http://127.0.0.1:${(host.address() as AddressInfo).port}`,
    });
    expect(app.said()).toMatch(/^Agent Factory admin: http:\/\/localhost:\d+\nDatabase: af_test_/);

    const started = await fetch(app.url + "/api/index/job", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"dropping":0}',
    });
    expect(started.status).toBe(202);
    await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);
    const { running } = (await (await fetch(app.url + "/api/index")).json()) as Json<IndexState>;
    expect(running).toMatchObject({ outcome: "running" });

    // As long as its row is held, the run cannot write down its end, and the app has to wait.
    const held = await pools.index.connect();
    onTestFinished(() => held.release(true));
    await held.query("BEGIN");
    await held.query("SELECT FROM runs FOR UPDATE");
    // Ctrl-C reaches the run as well. pnpm, which started the app, passes it on to the app alone.
    app.all("SIGINT");
    const answers = () =>
      fetch(app.url).then(
        () => true,
        () => false,
      );
    await expect.poll(answers, { interval: 10, timeout: 10_000 }).toBe(false);
    app.again("SIGINT");
    await held.query("COMMIT");
    expect(await app.ended).toBe(0);
    const { rows } = await pools.index.query("SELECT finished_at,problem FROM runs");
    expect(rows).toEqual([
      {
        finished_at: expect.any(Date) as Date,
        problem: "The run was stopped before it was done.",
      },
    ]);
    expect(app.said()).not.toContain("glpat-secret");
  },
  90_000,
);

it("shows the dev environment when it is asked to, and says so if it does not know where that is", async () => {
  const own = { DATABASE_URL: "postgres://af:af@localhost:1/mine", AF_ADMIN_PORT: "0" };
  const lost = await start(own, "--on-dev");
  expect(await lost.ended).toBe(1);
  expect(lost.said()).toMatch(/^Set AF_ADMIN_DEV_DATABASE_URL in \.env/);
  const url = "postgres://sam:open-sesame@127.0.0.1:1/factory";
  const app = await start({ ...own, AF_ADMIN_DEV_DATABASE_URL: url }, "--on-dev");
  expect(app.said()).toContain("Dev environment, database: factory on 127.0.0.1\n");
  expect(app.said()).not.toContain("open-sesame");
  expect(await (await fetch(app.url + "/api/app")).json()).toMatchObject({
    ...{ onDev: true, database: { name: "factory", host: "127.0.0.1" } },
  });
}, 60_000);

it("says so when its port is taken", async () => {
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void other.close());
  const port = String((other.address() as AddressInfo).port);
  const app = await start({ AF_ADMIN_PORT: port });
  expect(await app.ended).toBe(1);
  expect(app.said()).toBe(
    `Port ${port} is in use. Is the admin app running already? Set AF_ADMIN_PORT to use another one.\n`,
  );
}, 60_000);

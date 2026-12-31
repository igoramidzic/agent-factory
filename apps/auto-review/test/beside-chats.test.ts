/** `scripts/start.mjs`, which can run this service and the chat evaluator beside the chats in their container. */

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const TOKEN = "glpat-secret";

/** Says how it was started, stays, and needs a moment to stop, as the real ones do. */
const program = `
import { spawn } from "node:child_process";
const { PORT, AF_API_PORT, AF_AUTO_REVIEW_GITLAB_TOKEN, AF_CHAT_EVALUATOR_MAX, AF_SECRET_KEY } = process.env;
if (process.env.LEAVES_ONE && process.argv.includes("--serve")) {
  const { pid } = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  console.log("leaves " + pid);
}
console.log(JSON.stringify({
  app: process.cwd().split("/").at(-1),
  pid: process.pid,
  args: process.argv.slice(2),
  env: { PORT, AF_API_PORT, AF_AUTO_REVIEW_GITLAB_TOKEN, AF_CHAT_EVALUATOR_MAX, AF_SECRET_KEY },
}));
setInterval(() => {}, 1000);
process.once("SIGTERM", () => setTimeout(() => {
  console.log(process.cwd().split("/").at(-1) + " stopped");
  process.exit(0);
}, 200));
`;

function isThere(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

interface Started {
  app: string;
  pid: number;
  args: string[];
  env: Record<string, string>;
}

/** The start script with stand-ins for both services, away from the `.env` of this machine. */
function start(settings: Record<string, string> = {}, apps = ["api", "auto-review"]) {
  const dir = mkdtempSync(join(tmpdir(), "af-start-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  cpSync(join(root, "scripts/start.mjs"), join(dir, "scripts/start.mjs"));
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  for (const app of apps) {
    mkdirSync(join(dir, "apps", app, "src"), { recursive: true });
    writeFileSync(join(dir, "apps", app, "src/main.ts"), program);
  }
  const child = spawn(process.execPath, [join(dir, "scripts/start.mjs")], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORT: "8080",
      AF_AUTO_REVIEW_GITLAB_TOKEN: TOKEN,
      ...settings,
    },
    detached: true,
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part: Buffer) => (said += part.toString()));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  onTestFinished(() => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      // All of it has ended.
    }
  });
  const started = (app: string) =>
    said
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Started)
      .filter((one) => one.app === app);
  const running = async (app: string, times = 1) => {
    await expect.poll(() => started(app).length, { timeout: 20_000 }).toBe(times);
    return started(app).at(-1)!;
  };
  return { said: () => said, ended, started, running, stop: () => child.kill("SIGTERM") };
}

it("starts the chats alone unless it is told to", async () => {
  const { running, started, stop, ended } = start();
  expect((await running("api")).env).toEqual({ PORT: "8080", AF_API_PORT: "8080" });
  stop();
  expect(await ended).toBe(0);
  expect(started("auto-review")).toEqual([]);
}, 30_000);

it("starts reviews beside the chats, on a port of their own", async () => {
  const { running, said, stop, ended } = start({ AF_START_ROLES: "api,auto-review" });
  // The chats have no use for the token of the account that reviews.
  expect((await running("api")).env).toEqual({ PORT: "8080", AF_API_PORT: "8080" });
  expect((await running("auto-review")).env).toMatchObject({
    PORT: "0",
    AF_AUTO_REVIEW_GITLAB_TOKEN: TOKEN,
  });
  stop();
  // Both had the time to hand back their work.
  expect(await ended).toBe(0);
  expect(said()).toContain("api stopped");
  expect(said()).toContain("auto-review stopped");
}, 30_000);

it("starts reviews again when they end, and leaves the chats alone", async () => {
  const { running, started, said, stop, ended } = start({ AF_START_ROLES: "api,auto-review" });
  await running("api");
  process.kill((await running("auto-review")).pid, "SIGKILL");
  await running("auto-review", 2);
  expect(said()).toContain("Auto review ended (SIGKILL)");
  expect(started("api")).toHaveLength(1);
  stop();
  expect(await ended).toBe(0);
}, 30_000);

it("keeps the chats going when reviews cannot even be started", async () => {
  // Node cannot start a process in a folder that is not there. Without memory it fails in the same way.
  const { running, started, said, stop, ended } = start({ AF_START_ROLES: "api,auto-review" }, [
    "api",
  ]);
  await running("api");
  await expect.poll(said, { timeout: 20_000 }).toMatch(/\(ENOENT\).* in 2 s/);
  expect(started("api")).toHaveLength(1);
  stop();
  expect(await ended).toBe(0);
}, 30_000);

it("ends with the chats, so that the platform starts both again", async () => {
  const { running, said, ended } = start({ AF_START_ROLES: "api,auto-review" });
  await running("auto-review");
  process.kill((await running("api")).pid, "SIGKILL");
  expect(await ended).toBe(1);
  expect(said()).toContain("auto-review stopped");
}, 30_000);

it("holds test chats beside the chats, without what opens their accounts", async () => {
  const secret = { AF_SECRET_KEY: "of-the-chats" };
  const { running, said, stop, ended } = start(
    { AF_START_ROLES: "api,chat-evaluator", ...secret },
    ["api", "chat-evaluator"],
  );
  expect((await running("api")).env).toMatchObject(secret);
  const { args, env } = await running("chat-evaluator");
  expect(args).toEqual(["--serve"]);
  // A few at a time, unless the deployment says more.
  expect(env).toEqual({ PORT: "8080", AF_API_PORT: "8080", AF_CHAT_EVALUATOR_MAX: "2" });
  stop();
  expect(await ended).toBe(0);
  expect(said()).toContain("chat-evaluator stopped");
}, 30_000);

it("leaves no program of a test chat behind when the evaluator is killed", async () => {
  const { running, said, stop, ended } = start(
    { AF_START_ROLES: "api,chat-evaluator", LEAVES_ONE: "true" },
    ["api", "chat-evaluator"],
  );
  const { pid } = await running("chat-evaluator");
  const left = Number(/leaves (\d+)/.exec(said())![1]);
  expect(process.kill(left, 0)).toBe(true);
  process.kill(pid, "SIGKILL");
  await expect.poll(() => isThere(left), { timeout: 10_000 }).toBe(false);
  await running("chat-evaluator", 2);
  expect(said()).toContain("The chat evaluator ended (SIGKILL)");
  stop();
  expect(await ended).toBe(0);
}, 30_000);

it.each(["worker", "api,runner", "auto-review"])("refuses the roles %s", async (roles) => {
  const { said, ended } = start({ AF_START_ROLES: roles });
  expect(await ended).toBe(2);
  expect(said()).toContain("AF_START_ROLES");
});

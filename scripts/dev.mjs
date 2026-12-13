#!/usr/bin/env node
/**
 * `pnpm dev`: the whole factory on this machine, in one terminal.
 *
 *   1. settings          .env and config/factory.yaml, created from the examples if missing
 *                        (the local ones, unless AF_PROFILE=cloud is in the shell)
 *   2. container runtime podman for a local factory (docker only when asked for);
 *                        for the cloud profile, whichever of the two is installed
 *   3. PostgreSQL        in a container (af-postgres), unless DATABASE_URL already answers
 *   4. sandbox image     with the agent CLI engine: built from deploy/sandbox/Containerfile
 *                        the first time
 *   5. API, worker, web  started together; the web app opens in the browser
 *
 * What runs follows AF_PROFILE and the rest of .env: `local` (an agent CLI in
 * Podman, plain git, no sign-in) or `cloud` (GitHub and a model API, as deployed).
 *
 * Ctrl-C stops the three programs; tasks in flight go back in the queue and carry
 * on at the next start. PostgreSQL keeps running: `pnpm dev:stop` stops it and
 * removes any sandbox container left behind.
 *
 * Other commands: `node scripts/dev.mjs build-image` (also `pnpm sandbox:build`),
 * `node scripts/dev.mjs login` (also `pnpm agent:login`: sign an agent CLI in once,
 * into the volume AF_SANDBOX_VOLUMES names), `node scripts/dev.mjs stop`.
 *
 * Plain Node, no dependencies, so that it also runs where a shell script would not.
 */

/* global setTimeout, URL, fetch */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const command = process.argv[2] ?? "start";
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
const say = (text) => console.log(`${paint("1;36", "dev")}     ${text}`);
const warn = (text) => console.log(`${paint("1;33", "dev")}     ${text}`);

function fail(message) {
  console.error(`\n${paint("1;31", "dev")}     ${message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function ensureFile(path, example, what) {
  if (existsSync(join(root, path))) return false;
  copyFileSync(join(root, example), join(root, path));
  say(`Created ${path} from ${example}: ${what}`);
  return true;
}

// A first run with no settings at all is a local one, unless the shell says otherwise.
if (process.env.AF_PROFILE === "cloud") {
  ensureFile(".env", ".env.example", "the cloud profile; fill in the model key and GITHUB_TOKEN.");
} else {
  ensureFile(
    ".env",
    ".env.local.example",
    "the local profile; edit it to give the agent its credentials. (For GitHub and a model API instead, start from .env.example.)",
  );
}
// Variables already in the environment win over the file.
process.loadEnvFile(join(root, ".env"));
const env = process.env;

const setting = (name, fallback) =>
  env[name] === undefined || env[name] === "" ? fallback : env[name];

// What the profile decides when nothing sets it: PROFILES in packages/core/src/config.ts.
const profile = setting("AF_PROFILE", "cloud");
if (!["cloud", "local"].includes(profile)) fail(`AF_PROFILE is "${profile}". Known: cloud, local.`);
const local = profile === "local";
const DEFAULT_IMAGE = "agent-factory-sandbox:latest";
const engine = setting("AF_AGENT_ENGINE", local ? "cli" : "api");
const sandboxImage = setting("AF_SANDBOX_IMAGE", local ? DEFAULT_IMAGE : "node:24-bookworm");
const sandboxProvider = setting("AF_SANDBOX_PROVIDER", "docker");

// ---------------------------------------------------------------------------
// Container runtime
// ---------------------------------------------------------------------------

function run(binary, args, options = {}) {
  const result = spawnSync(binary, args, { encoding: "utf8", ...options });
  return {
    ok: result.status === 0,
    missing: result.error?.code === "ENOENT",
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function pickRuntime() {
  const wanted = env.AF_SANDBOX_RUNTIME;
  // A local factory runs on Podman and never falls back to Docker by itself: Docker
  // Desktop needs a licence many workplaces do not have. Docker is used only when
  // AF_SANDBOX_RUNTIME=docker asks for it.
  const known = local ? [] : ["docker", "podman"];
  const candidates = wanted
    ? [wanted, ...known.filter((name) => name !== wanted)]
    : local
      ? ["podman"]
      : known;
  for (const name of candidates) {
    const version = run(name, ["--version"]);
    if (version.missing || !version.ok) continue;
    const info = run(name, ["info"]);
    if (!info.ok) {
      const hint =
        name === "podman"
          ? "Start it with `podman machine start` (macOS, Windows), or check `podman info`."
          : "Start Docker Desktop or the docker service, then check `docker info`.";
      fail(`${name} is installed but not running.\n        ${hint}`);
    }
    if (wanted && name !== wanted) warn(`${wanted} was not found; using ${name} instead.`);
    return name;
  }
  return fail(
    local
      ? `${candidates[0]} was not found. Install Podman (https://podman.io), then run \`pnpm dev\` again.`
      : "Neither podman nor docker was found. Install Podman (https://podman.io) or Docker, then run `pnpm dev` again.",
  );
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

const POSTGRES_CONTAINER = "af-postgres";

function canConnect(host, port, timeoutMs = 1500) {
  return new Promise((done) => {
    const socket = createConnection({ host, port });
    const finish = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function ensurePostgres(runtime) {
  const url = new URL(setting("DATABASE_URL", "postgres://af:af@localhost:5432/agent_factory"));
  const host = url.hostname;
  const port = Number(url.port || 5432);
  if (await canConnect(host, port)) {
    say(`PostgreSQL answers on ${host}:${port}.`);
    return;
  }
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    fail(
      `PostgreSQL at ${host}:${port} (DATABASE_URL) does not answer, and it is not on this machine to start.`,
    );
  }

  const exists = run(runtime, ["container", "inspect", POSTGRES_CONTAINER]).ok;
  if (exists) {
    say(`Starting PostgreSQL (container ${POSTGRES_CONTAINER}).`);
    const started = run(runtime, ["start", POSTGRES_CONTAINER]);
    if (!started.ok) fail(`Could not start ${POSTGRES_CONTAINER}: ${started.stderr.trim()}`);
  } else {
    const image = setting("AF_POSTGRES_IMAGE", "docker.io/library/postgres:16-alpine");
    say(
      `Starting PostgreSQL in a container (${image}); its data is kept in the volume af-postgres-data.`,
    );
    const created = run(
      runtime,
      [
        "run",
        "-d",
        "--name",
        POSTGRES_CONTAINER,
        "-e",
        `POSTGRES_USER=${decodeURIComponent(url.username || "af")}`,
        "-e",
        `POSTGRES_PASSWORD=${decodeURIComponent(url.password || "af")}`,
        "-e",
        `POSTGRES_DB=${url.pathname.replace(/^\//, "") || "agent_factory"}`,
        "-p",
        `127.0.0.1:${port}:5432`,
        "-v",
        "af-postgres-data:/var/lib/postgresql/data",
        image,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    if (!created.ok) {
      fail(
        `Could not start PostgreSQL: ${created.stderr.trim()}\n        If the image cannot be pulled here, set AF_POSTGRES_IMAGE in .env to one your registry has, or point DATABASE_URL at an existing PostgreSQL 14+.`,
      );
    }
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = run(runtime, [
      "exec",
      POSTGRES_CONTAINER,
      "pg_isready",
      "-q",
      "-U",
      decodeURIComponent(url.username || "af"),
    ]);
    if (ready.ok && (await canConnect(host, port))) return;
    await sleep(500);
  }
  fail(`PostgreSQL did not become ready. Look at \`${runtime} logs ${POSTGRES_CONTAINER}\`.`);
}

// ---------------------------------------------------------------------------
// Sandbox image
// ---------------------------------------------------------------------------

function hasImage(runtime, image) {
  return run(runtime, ["image", "inspect", image]).ok;
}

function buildImage(runtime, image) {
  const context = join(root, "deploy", "sandbox");
  const args = ["build", "-t", image, "-f", join(context, "Containerfile")];
  const pass = (arg, value) => value && args.push("--build-arg", `${arg}=${value}`);
  // e.g. "host", when the way out of this network is a proxy on this machine.
  if (env.AF_SANDBOX_BUILD_NETWORK) args.push("--network", env.AF_SANDBOX_BUILD_NETWORK);
  pass("BASE_IMAGE", env.AF_SANDBOX_BASE_IMAGE);
  pass("AGENT_INSTALL", env.AF_AGENT_INSTALL);
  // What the build needs to get out of this network, if anything.
  for (const name of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
  ]) {
    pass(name, env[name]);
  }
  args.push(context);
  const certs = readdirSync(join(context, "certs")).filter((name) => name.endsWith(".crt"));
  say(
    `Building the sandbox image ${image} with ${runtime}${certs.length > 0 ? ` (trusting ${certs.length} extra root certificate${certs.length === 1 ? "" : "s"})` : ""}. The first build takes a few minutes.`,
  );
  const built = spawnSync(runtime, args, { stdio: "inherit" });
  return built.status === 0;
}

function ensureImage(runtime) {
  const image = sandboxImage;
  if (hasImage(runtime, image)) return;
  if (image !== DEFAULT_IMAGE) {
    warn(
      `The sandbox image ${image} is not on this machine yet; ${runtime} will try to pull it for the first task.`,
    );
    return;
  }
  if (env.AF_DEV_SKIP_IMAGE === "1") {
    warn(
      `The sandbox image ${image} does not exist and AF_DEV_SKIP_IMAGE=1: tasks will fail until \`pnpm sandbox:build\` has run.`,
    );
    return;
  }
  if (!buildImage(runtime, image)) {
    warn(
      `The sandbox image could not be built, so tasks will fail until it can. The web app starts anyway.\n        Fix what the build printed above (often: a base image this network cannot pull, set AF_SANDBOX_BASE_IMAGE;\n        or a missing root certificate, see deploy/sandbox/certs), then run \`pnpm sandbox:build\`.`,
    );
  }
}

// ---------------------------------------------------------------------------
// The three programs
// ---------------------------------------------------------------------------

const LEVELS = { 10: "trace", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "fatal" };

/** A structured log line as a person reads it; anything else as it is. */
function humanize(line) {
  if (!line.startsWith("{")) return line;
  try {
    const { level, msg, ...rest } = JSON.parse(line);
    for (const noise of ["time", "pid", "hostname", "reqId"]) delete rest[noise];
    const name = LEVELS[level] ?? "info";
    const extra = Object.keys(rest).length > 0 ? ` ${paint("2", JSON.stringify(rest))}` : "";
    const text = `${msg ?? ""}${extra}`;
    return name === "error" || name === "fatal"
      ? paint("31", text)
      : name === "warn"
        ? paint("33", text)
        : text;
  } catch {
    return line;
  }
}

const children = [];
let stopping = false;

function start(name, tint, cwd, args, extraEnv = {}, onLine) {
  const child = spawn(process.execPath, args, {
    cwd: join(root, cwd),
    env: { ...env, FORCE_COLOR: color ? "1" : "0", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const label = paint(tint, name.padEnd(7));
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => {
      onLine?.(line);
      // Requests the web app polls with are not news.
      if (name === "api" && /"msg":"(incoming request|request completed)"/.test(line)) return;
      console.log(`${label} ${humanize(line)}`);
    });
  }
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.log(
      `${label} ${paint("31", `stopped unexpectedly (${signal ?? `exit code ${code}`}).`)}`,
    );
    void shutdown(1);
  });
  children.push({ name, child });
  return child;
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  say("Stopping. Tasks in flight go back in the queue.");
  for (const { child } of children) if (child.exitCode === null) child.kill("SIGINT");
  const deadline = Date.now() + 45_000;
  while (children.some(({ child }) => child.exitCode === null && child.signalCode === null)) {
    if (Date.now() > deadline) {
      for (const { child } of children) child.kill("SIGKILL");
      break;
    }
    await sleep(100);
  }
  process.exit(code);
}

async function waitForApi(port) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return true;
    } catch {
      // Not up yet.
    }
    if (stopping) return false;
    await sleep(500);
  }
  return false;
}

function openBrowser(url) {
  if (env.AF_DEV_NO_OPEN === "1" || env.CI) return;
  const [binary, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(binary, args, { stdio: "ignore", detached: true })
      .on("error", () => undefined)
      .unref();
  } catch {
    // No browser to open: the address is printed.
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

if (command === "build-image") {
  const runtime = pickRuntime();
  process.exit(buildImage(runtime, setting("AF_SANDBOX_IMAGE", DEFAULT_IMAGE)) ? 0 : 1);
}

if (command === "stop") {
  const runtime = pickRuntime();
  const sandboxes = run(runtime, ["ps", "-a", "-q", "--filter", "label=agent-factory=1"])
    .stdout.split("\n")
    .filter(Boolean);
  if (sandboxes.length > 0) {
    run(runtime, ["rm", "-f", ...sandboxes]);
    say(`Removed ${sandboxes.length} sandbox container${sandboxes.length === 1 ? "" : "s"}.`);
  }
  if (run(runtime, ["container", "inspect", POSTGRES_CONTAINER]).ok) {
    run(runtime, ["stop", POSTGRES_CONTAINER]);
    say(
      `Stopped PostgreSQL (${POSTGRES_CONTAINER}). Its data is kept; \`pnpm dev\` starts it again.`,
    );
  }
  process.exit(0);
}

if (command === "login") {
  // Signs an agent CLI in once, into the named volume every sandbox mounts.
  const volumes = setting("AF_SANDBOX_VOLUMES", "")
    .split(",")
    .map((volume) => volume.trim())
    .filter(Boolean);
  if (volumes.length === 0) {
    fail(
      "Nowhere to keep the sign-in: set AF_SANDBOX_VOLUMES in .env first, for Antigravity\n        AF_SANDBOX_VOLUMES=agent-factory-agent-home:/root/.gemini",
    );
  }
  const cli = setting("AF_AGENT_CLI", "antigravity");
  const binary = process.argv[3] ?? { antigravity: "agy", claude: "claude" }[cli];
  if (!binary) fail("Say which command signs in: `pnpm agent:login <command>`.");
  const runtime = pickRuntime();
  const image = setting("AF_SANDBOX_IMAGE", DEFAULT_IMAGE);
  if (!run(runtime, ["image", "inspect", image]).ok && !buildImage(runtime, image)) process.exit(1);
  say(`Starting ${binary} in a container. Sign in when it asks, then quit it.`);
  const args = ["run", "--rm", "-it", "--network", setting("AF_SANDBOX_NETWORK", "bridge")];
  for (const volume of volumes) args.push("--volume", volume);
  // A login shell, as tasks use: the image puts the agent on its PATH there.
  args.push(image, "bash", "-lc", `exec ${binary}`);
  const session = spawnSync(runtime, args, { stdio: "inherit" });
  if (session.status === 0)
    say("Kept in the volume: every task's container finds the sign-in there.");
  process.exit(session.status ?? 1);
}

if (command !== "start")
  fail(`Unknown command "${command}". Known: start, stop, build-image, login.`);

if (!existsSync(join(root, "node_modules", "tsx")))
  fail("Dependencies are not installed. Run `pnpm install` first.");
const CATALOG = "config/factory.yaml";
// Only the default catalog is made here; one named in AF_CONFIG_PATH is yours.
const createdCatalog =
  setting("AF_CONFIG_PATH", CATALOG) === CATALOG &&
  ensureFile(
    CATALOG,
    local ? "config/factory.local.example.yaml" : "config/factory.example.yaml",
    "list your repositories in it. It is read again whenever you save it.",
  );

const runtime = pickRuntime();
say(
  `Profile ${profile}: ${engine === "cli" ? "an agent CLI in each sandbox" : "the model loop in the worker"}, sandboxes in ${sandboxProvider === "docker" ? runtime : sandboxProvider}.`,
);
await ensurePostgres(runtime);
// The agent CLI lives in the sandbox image, so that image has to be there.
if (sandboxProvider === "docker" && engine === "cli") ensureImage(runtime);

const apiPort = Number(setting("AF_API_PORT", "8080"));
const shared = { AF_SANDBOX_RUNTIME: runtime };
const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

start("api", "35", "apps/api", [tsx, "src/main.ts"], shared);
if (!(await waitForApi(apiPort))) {
  if (!stopping) {
    console.error(
      `\n${paint("1;31", "dev")}     The API did not come up on port ${apiPort}; see its output above.\n`,
    );
    await shutdown(1);
  }
} else {
  start("worker", "32", "apps/worker", [tsx, "src/main.ts"], shared);
  let opened = false;
  start(
    "web",
    "34",
    "apps/web",
    [join(root, "apps", "web", "node_modules", "vite", "bin", "vite.js")],
    { AF_API_URL: `http://127.0.0.1:${apiPort}` },
    (line) => {
      // Vite says which port it got; that is the address to open.
      const url = /(https?:\/\/(?:localhost|127\.0\.0\.1):\d+)\/?/.exec(
        // eslint-disable-next-line no-control-regex -- terminal colour codes
        line.replace(/\u001b\[[0-9;]*m/g, ""),
      )?.[1];
      if (!url || opened) return;
      opened = true;
      console.log("");
      say(`${paint("1", "Agent Factory is running:")} ${paint("4", url)}`);
      if (createdCatalog) say(`Add your repositories to ${CATALOG} before submitting a task.`);
      say("Ctrl-C stops it.");
      console.log("");
      openBrowser(url);
    },
  );
}

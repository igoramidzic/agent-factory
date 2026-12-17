#!/usr/bin/env node
// Runs the API and the worker as one program, for a deployment that is a single
// container on a single port (docs/cloud-run.md). Elsewhere they are two services.
//
//   node scripts/start.mjs            both
//   node scripts/start.mjs api        one of them
//   node scripts/start.mjs runner     a worker that does the queued work and exits
//                                     (AF_WORKER_MODE=once): what a job per task runs
//
// Without arguments, AF_START_ROLES names the programs instead ("runner"), for a
// platform where the environment is easier to set than the command.
//
// The API starts first and applies migrations; the worker starts once it answers.
// When either stops, the other is stopped and this exits, so the platform restarts
// the container whole.
//
// With AF_DB_EMBEDDED on, a PostgreSQL server is started inside this container
// first, empty, and both programs use it instead of DATABASE_URL. Its data lives
// only as long as the container: for a deployment whose own database is not
// ready yet.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const named = process.argv.slice(2);
const wanted =
  named.length > 0 ? named : (process.env.AF_START_ROLES ?? "").split(/[\s,]+/).filter(Boolean);
const roles = wanted.length > 0 ? wanted : ["api", "worker"];
for (const role of roles) {
  if (role !== "api" && role !== "worker" && role !== "runner") {
    console.error(`Unknown program "${role}". Known: api, worker, runner.`);
    process.exit(2);
  }
}
const runner = roles.includes("runner");
if (runner && roles.length > 1) {
  console.error("[start] A runner is started alone: `node scripts/start.mjs runner`.");
  process.exit(2);
}

// A platform that picks the port says so in PORT.
const env = { ...process.env };
if (runner) env.AF_WORKER_MODE = "once";
if (!env.AF_API_PORT && env.PORT) env.AF_API_PORT = env.PORT;
const port = env.AF_API_PORT ?? "8080";

// Behind a proxy, `fetch` uses it only when Node is told to; git and curl in the
// sandboxes read the variables themselves.
if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) {
  env.NODE_USE_ENV_PROXY ??= "1";
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 21) || major === 23) {
    console.error(
      `[start] A proxy is configured, but Node ${process.versions.node} cannot send fetch through one (22.21 or 24 and later can). Calls to GitLab and to the model will go direct and may time out: use a newer Node base image.`,
    );
  }
}

const children = new Map();
/** The embedded PostgreSQL server, when AF_DB_EMBEDDED is on. */
let database;
let stopping = false;

const running = (child) => child.exitCode === null && child.signalCode === null;

/** Stops the database last, once the programs that use it are gone, then exits. */
function finish(code) {
  if (!database || !running(database)) process.exit(code);
  database.once("exit", () => process.exit(code));
  // SIGINT: PostgreSQL's fast shutdown. Its data is thrown away anyway.
  database.kill("SIGINT");
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) child.kill("SIGTERM");
  // The worker hands its tasks back before it exits; give it the time, then leave.
  const timer = setTimeout(() => {
    for (const child of children.values()) child.kill("SIGKILL");
    if (database && running(database)) database.kill("SIGKILL");
    process.exit(code);
  }, 50_000);
  timer.unref();
  const check = setInterval(() => {
    if (children.size === 0) {
      clearInterval(check);
      finish(code);
    }
  }, 100);
}

function start(role) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: join(root, "apps", role === "runner" ? "worker" : role),
    env,
    stdio: "inherit",
  });
  children.set(role, child);
  child.on("exit", (code, signal) => {
    children.delete(role);
    // A runner ends when its work is done: that is its success, not a fault.
    if (role === "runner" && !stopping) {
      stopping = true;
      process.exit(code ?? 1);
    }
    if (!stopping) {
      console.error(`The ${role} stopped (${signal ?? `exit code ${code}`}); stopping.`);
      stop(code === 0 || code === null ? 1 : code);
    }
  });
  child.on("error", (error) => {
    console.error(`Could not start the ${role}: ${error.message}`);
    children.delete(role);
    stop(1);
  });
}

async function apiAnswers() {
  for (let attempt = 0; attempt < 300 && !stopping; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isOn = (value) => /^(1|true|yes|on)$/i.test(value?.trim() ?? "");

/**
 * The folder with PostgreSQL's programs: AF_DB_EMBEDDED_BIN, else the newest
 * version Debian's packages installed, else wherever `initdb` is on the PATH.
 */
function postgresBin() {
  if (env.AF_DB_EMBEDDED_BIN) return env.AF_DB_EMBEDDED_BIN;
  const debian = "/usr/lib/postgresql";
  if (existsSync(debian)) {
    const versions = readdirSync(debian)
      .filter((name) => /^\d+$/.test(name))
      .sort((a, b) => Number(b) - Number(a));
    for (const version of versions) {
      const bin = join(debian, version, "bin");
      if (existsSync(join(bin, "initdb"))) return bin;
    }
  }
  const found = spawnSync("sh", ["-c", "command -v initdb"], { encoding: "utf8" });
  if (found.status === 0 && found.stdout.trim()) return dirname(found.stdout.trim());
  return undefined;
}

/** Whether the server takes connections: pg_isready when it is there, else the port opening. */
async function databaseReady(bin, dbPort) {
  const isready = join(bin, "pg_isready");
  if (existsSync(isready)) {
    return spawnSync(isready, ["-q", "-h", "127.0.0.1", "-p", dbPort]).status === 0;
  }
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: Number(dbPort) });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * Creates an empty PostgreSQL cluster in AF_DATA_DIR, starts it on 127.0.0.1 and
 * points the programs at it. Whatever an earlier start left there is removed.
 */
async function startDatabase() {
  const bin = postgresBin();
  if (!bin) {
    throw new Error(
      "AF_DB_EMBEDDED is on, but PostgreSQL is not installed in this image (no initdb under /usr/lib/postgresql or on the PATH). Install the postgresql package, or set AF_DB_EMBEDDED_BIN to the folder with initdb and postgres.",
    );
  }
  const dbPort = env.AF_DB_EMBEDDED_PORT ?? "5432";
  const base = join(env.AF_DATA_DIR ?? join(tmpdir(), "agent-factory"), "embedded-postgres");
  const data = join(base, "data");
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true, mode: 0o700 });

  // A password of its own, so that commands the agents run in this container
  // cannot use the database without one.
  const password = randomBytes(24).toString("hex");
  const passwordFile = join(base, "password");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  const init = spawnSync(
    join(bin, "initdb"),
    [
      "-D",
      data,
      "-U",
      "af",
      `--pwfile=${passwordFile}`,
      "--auth=scram-sha-256",
      "--encoding=UTF8",
      "--locale=C",
      "--no-sync",
    ],
    { encoding: "utf8" },
  );
  rmSync(passwordFile, { force: true });
  if (init.status !== 0) {
    throw new Error(
      `initdb failed (${init.error?.message ?? `exit code ${init.status}`}):\n${init.stdout ?? ""}${init.stderr ?? ""}`,
    );
  }

  database = spawn(
    join(bin, "postgres"),
    [
      "-D",
      data,
      "-h",
      "127.0.0.1",
      "-p",
      dbPort,
      // No Unix socket: its default folder is not writable by this user.
      "-k",
      "",
      // Nothing here outlives the container, so nothing needs to reach the disk safely.
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
      // Shared memory through files in the data folder: works without /dev/shm.
      "-c",
      "dynamic_shared_memory_type=mmap",
      "-c",
      "shared_buffers=64MB",
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  database.on("exit", (code, signal) => {
    if (!stopping) {
      console.error(`The database stopped (${signal ?? `exit code ${code}`}); stopping.`);
      stop(1);
    }
  });
  database.on("error", (error) => {
    console.error(`Could not start the database: ${error.message}`);
    stop(1);
  });

  for (let attempt = 0; attempt < 60; attempt++) {
    if (stopping || !running(database)) throw new Error("The database stopped while starting.");
    if (await databaseReady(bin, dbPort)) break;
    if (attempt === 59) throw new Error("The database did not take connections within 30 s.");
    await sleep(500);
  }

  // These programs use this database and no other, whatever the platform set.
  const replaced = ["AF_DB_HOST", "AF_DB_USER", "AF_DB_NAME", "AF_DB_SCHEMA"];
  const ignored = ["DATABASE_URL", "AF_DB_AUTH", ...replaced].filter((name) => env[name]);
  for (const name of replaced) delete env[name];
  env.DATABASE_URL = `postgres://af:${password}@127.0.0.1:${dbPort}/postgres`;
  env.AF_DB_AUTH = "password";
  console.log(
    `[start] AF_DB_EMBEDDED: PostgreSQL (${bin}) is running in this container on 127.0.0.1:${dbPort}. It starts empty and its data is lost when the container stops.` +
      (ignored.length > 0 ? ` Not used: ${ignored.join(", ")}.` : ""),
  );
}

process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

if (
  isOn(env.AF_DB_EMBEDDED) &&
  (env.AF_CLOUD_SQL_INSTANCE || env.DATABASE_URL || env.AF_DB_HOST || env.AF_DB_AUTH === "gcp-iam")
) {
  console.error("[start] Refusing AF_DB_EMBEDDED with external database settings.");
  process.exit(2);
}
const mode = env.AF_WORKER_MODE ?? "run";
if (runner) {
  // The image may turn the embedded database on for the service. A runner is
  // another machine: it can only use the database the settings name.
  if (env.AF_STORE_URL) {
    console.log(
      "[start] AF_STORE_URL is set: this runner uses no database. It asks the service at that address for everything.",
    );
  } else if (isOn(env.AF_DB_EMBEDDED)) {
    console.log(
      "[start] AF_DB_EMBEDDED is ignored by a runner: it uses DATABASE_URL or the AF_DB_* settings, which must name the database the service uses.",
    );
  }
} else if (
  isOn(env.AF_DB_EMBEDDED) &&
  mode !== "run" &&
  // Runners that reach this database all the same: through the service's API, or
  // because they are processes in this container.
  !(mode === "dispatch" && (isOn(env.AF_RUNNER_API) || env.AF_RUNNER === "process"))
) {
  console.error(
    `[start] AF_WORKER_MODE=${mode} cannot be used with AF_DB_EMBEDDED: runners are other machines and cannot reach a database inside this container. Either set AF_RUNNER_API=true here and AF_STORE_URL on the runners, which then ask this service for everything, or set AF_DB_EMBEDDED=false and give the service and the runners the same database.`,
  );
  process.exit(2);
} else if (isOn(env.AF_DB_EMBEDDED)) {
  if (!(roles.includes("api") && roles.includes("worker"))) {
    console.error(
      "[start] AF_DB_EMBEDDED needs the API and the worker in this one container: start both, or turn it off.",
    );
    process.exit(2);
  }
  try {
    await startDatabase();
  } catch (error) {
    console.error(`[start] ${error.message}`);
    stop(1);
  }
}

if (runner) start("runner");
if (!stopping && roles.includes("api")) start("api");
if (!stopping && roles.includes("worker")) {
  if (roles.includes("api") && !(await apiAnswers())) {
    if (!stopping) {
      console.error("The API did not answer on /health within five minutes; stopping.");
      stop(1);
    }
  } else if (!stopping) {
    start("worker");
  }
}

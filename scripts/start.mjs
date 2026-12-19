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
import { spawn } from "node:child_process";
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
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) child.kill("SIGTERM");
  // The worker hands its tasks back before it exits; give it the time, then leave.
  const timer = setTimeout(() => {
    for (const child of children.values()) child.kill("SIGKILL");
    process.exit(code);
  }, 50_000);
  timer.unref();
  const check = setInterval(() => {
    if (children.size === 0) {
      clearInterval(check);
      process.exit(code);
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

process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

if (runner && env.AF_STORE_URL) {
  console.log("[start] This runner uses the service API for storage (AF_STORE_URL).");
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

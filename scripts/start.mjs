#!/usr/bin/env node
// Runs the API, web assets and chat execution in one process. Two more roles each add a process of
// their own beside it: auto-review the reviews of apps/auto-review, and chat-evaluator the test chats of
// apps/chat-evaluator.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const BESIDE = {
  "auto-review": {
    name: "Auto review",
    // The platform's port is the API's. Nobody calls this one, so any free one will do.
    changes: () => ({ PORT: "0" }),
  },
  "chat-evaluator": {
    name: "The chat evaluator",
    args: ["--serve"],
    // It shares CPU, memory and connections to the database with the chats, so it holds only a few
    // test chats at once. They get to no real GitLab or Jira, and it has no use for what opens those.
    changes: () => ({
      AF_CHAT_EVALUATOR_MAX: env.AF_CHAT_EVALUATOR_MAX || "2",
      ...Object.fromEntries(OF_THE_CHATS.map((name) => [name, undefined])),
    }),
    // Each test chat has programs of its own. None may stay behind when the evaluator is killed.
    detached: true,
  },
};
const OF_THE_CHATS = [
  "AF_AUTO_REVIEW_GITLAB_TOKEN",
  "AF_BOOTSTRAP_TOKEN",
  "AF_CODEBASE_ANALYST_SECRET_KEY",
  "AF_JIRA_CLIENT_SECRET",
  "AF_SECRET_KEY",
  "GITLAB_TOKEN",
];
const roles =
  process.argv.length > 2
    ? process.argv.slice(2)
    : (process.env.AF_START_ROLES || "api").split(/[\s,]+/).filter(Boolean);
if (
  !roles.includes("api") ||
  roles.some((role) => role !== "api" && !Object.hasOwn(BESIDE, role))
) {
  console.error(
    `AF_START_ROLES is api, and with a comma after it what runs beside it: ${Object.keys(BESIDE).join(", ")}. There are no worker and runner roles any more.`,
  );
  process.exit(2);
}
const env = process.env;
// The admin app shows what runs here.
env.AF_START_ROLES = roles.join(",");
if (!env.AF_API_PORT && env.PORT) env.AF_API_PORT = env.PORT;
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

const start = (app, changes, { args = [], detached = false } = {}) =>
  spawn(process.execPath, ["--import", "tsx", "src/main.ts", ...args], {
    cwd: fileURLToPath(new URL(`../apps/${app}/`, import.meta.url)),
    env: { ...env, ...changes },
    stdio: "inherit",
    detached,
  });

const RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 5 * 60_000;
/** Cloud Run gives a container as long. */
const STOP_MS = 10_000;
let stopping = false;

/** Keeps a role going. Whatever ends it, such as a missing setting, the chats go on. */
function keep(role) {
  const { name, changes, args, detached } = BESIDE[role];
  let child;
  let retry;
  let retryMs = RETRY_MS;
  function run() {
    const started = Date.now();
    const mine = start(role, changes(), { args, detached });
    child = mine;
    const ended = (why) => {
      child = undefined;
      if (stopping) return;
      if (Date.now() - started > LONGEST_RETRY_MS) retryMs = RETRY_MS;
      console.error(
        `[start] ${name} ended (${why}). It starts again in ${retryMs / 1000} s. The chats are not affected.`,
      );
      retry = setTimeout(run, retryMs);
      retryMs = Math.min(retryMs * 2, LONGEST_RETRY_MS);
    };
    mine.on("exit", (code, signal) => {
      if (detached) killAll(mine);
      ended(signal ?? code);
    });
    mine.on("error", (error) => {
      // Without a process there is no exit either. One that has started still ends with one.
      if (mine.pid === undefined) ended(error.code);
    });
  }
  run();
  return {
    stop() {
      clearTimeout(retry);
      child?.kill();
      setTimeout(() => {
        if (!child) return;
        if (detached) killAll(child);
        else child.kill("SIGKILL");
      }, STOP_MS).unref();
    },
  };
}

/** Ends a process that has a group of its own, and whatever it started that is still there. */
function killAll({ pid }) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // All of it has ended.
  }
}

function stopBeside() {
  // A second signal would end them before they have handed back their work.
  if (stopping) return;
  stopping = true;
  for (const one of beside) one.stop();
}

// The API has no use for the token that the reviews are written with.
const api = start("api", { AF_AUTO_REVIEW_GITLAB_TOKEN: undefined });
const beside = Object.keys(BESIDE)
  .filter((role) => roles.includes(role))
  .map(keep);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    api.kill(signal);
    stopBeside();
  });
api.on("exit", (code) => {
  process.exitCode = code ?? 1;
  stopBeside();
});

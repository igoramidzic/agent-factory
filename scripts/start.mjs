#!/usr/bin/env node
// Runs the API, web assets and chat execution in one process. The role auto-review adds the reviews of
// apps/auto-review, in a process of their own.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const roles =
  process.argv.length > 2
    ? process.argv.slice(2)
    : (process.env.AF_START_ROLES || "api").split(/[\s,]+/).filter(Boolean);
if (!roles.includes("api") || roles.some((role) => !["api", "auto-review"].includes(role))) {
  console.error(
    "AF_START_ROLES is api, or api,auto-review to run auto review beside it. There are no worker and runner roles any more.",
  );
  process.exit(2);
}
const env = process.env;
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

const start = (app, changes) =>
  spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: fileURLToPath(new URL(`../apps/${app}/`, import.meta.url)),
    env: { ...env, ...changes },
    stdio: "inherit",
  });

const RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 5 * 60_000;
/** Cloud Run gives a container as long. */
const STOP_MS = 10_000;
let reviews;
let retry;
let retryMs = RETRY_MS;
let stopping = false;

/** Whatever ends the reviews, such as a missing setting, the chats go on. */
function startReviews() {
  const started = Date.now();
  // The platform's port is the API's. Nobody calls this one, so any free one will do.
  const child = start("auto-review", { PORT: "0" });
  reviews = child;
  const ended = (why) => {
    reviews = undefined;
    if (stopping) return;
    if (Date.now() - started > LONGEST_RETRY_MS) retryMs = RETRY_MS;
    console.error(
      `[start] Auto review ended (${why}). It starts again in ${retryMs / 1000} s. The chats are not affected.`,
    );
    retry = setTimeout(startReviews, retryMs);
    retryMs = Math.min(retryMs * 2, LONGEST_RETRY_MS);
  };
  child.on("exit", (code, signal) => ended(signal ?? code));
  child.on("error", (error) => {
    // Without a process there is no exit either. One that has started still ends with one.
    if (child.pid === undefined) ended(error.code);
  });
}

function stopReviews() {
  // A second signal would end them before they have handed back their work.
  if (stopping) return;
  stopping = true;
  clearTimeout(retry);
  reviews?.kill();
  setTimeout(() => reviews?.kill("SIGKILL"), STOP_MS).unref();
}

// The API has no use for the token that the reviews are written with.
const api = start("api", { AF_AUTO_REVIEW_GITLAB_TOKEN: undefined });
if (roles.includes("auto-review")) startReviews();
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    api.kill(signal);
    stopReviews();
  });
api.on("exit", (code) => {
  process.exitCode = code ?? 1;
  stopReviews();
});

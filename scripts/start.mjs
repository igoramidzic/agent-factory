#!/usr/bin/env node
// Run API, web assets and chat execution in the service process.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const roles =
  process.argv.length > 2
    ? process.argv.slice(2)
    : (process.env.AF_START_ROLES ?? "api").split(/[\s,]+/).filter(Boolean);
if (roles.some((role) => role !== "api")) {
  console.error(
    "Only the api service is supported. Remove worker and runner roles from AF_START_ROLES.",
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

const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  cwd: fileURLToPath(new URL("../apps/api/", import.meta.url)),
  env,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});

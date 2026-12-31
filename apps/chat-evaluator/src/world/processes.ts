/** The programs under test, run as they run for people: each as a process of its own. */

import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const app = (name: string) =>
  fileURLToPath(new URL(`../../../${name}/src/main.ts`, import.meta.url));

export type Environment = Record<string, string>;

/**
 * What the programs may know of this machine: how to reach a model, the database and the sandbox. The
 * rest of the settings stays here, so that no test chat gets to the real GitLab, Jira or Braintrust.
 */
const PASSED = [
  /^(PATH|HOME|TMPDIR|LANG|LC_ALL|USER|SHELL|XDG_RUNTIME_DIR|DOCKER_HOST|CONTAINER_HOST)$/,
  /^(HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|NODE_USE_ENV_PROXY|SSL_CERT_FILE)$/,
  /^(AF_MODEL_PROVIDER|ANTHROPIC_API_KEY|ANTHROPIC_BASE_URL|GOOGLE_\w+|CLOUDSDK_CONFIG)$/,
  /^(DATABASE_URL|AF_DB_(AUTH|HOST|USER|NAME))$/,
  /^(AF_SANDBOX_\w+|AF_ENVIRONMENT_\w+|AF_CHAT_SHELL|AF_CHAT_WEB\w*|AF_DEPLOYMENT_ENV)$/,
];
const LOCAL = "localhost,127.0.0.1";

export function passedOn(source: Record<string, string | undefined>): Environment {
  // What the commands of a chat get by name, such as the address of a company's registry.
  const named = new Set(
    (source.AF_SANDBOX_ENV ?? "").split(/[,\n]/).map((entry) => entry.split("=")[0]!.trim()),
  );
  const kept = Object.entries(source).filter(
    (entry): entry is [string, string] =>
      !!entry[1] && (named.has(entry[0]) || PASSED.some((pattern) => pattern.test(entry[0]))),
  );
  const env = Object.fromEntries(kept);
  // What is simulated is on this machine, where no proxy leads.
  for (const name of ["NO_PROXY", "no_proxy"])
    env[name] = [source.NO_PROXY ?? source.no_proxy, LOCAL].filter(Boolean).join(",");
  return env;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export interface Program {
  /** The end of what it wrote. */
  output: () => string;
  /** Set once it has ended. */
  exitCode: () => number | null | undefined;
  ended: Promise<number | null>;
  stop: () => Promise<void>;
}

const KEPT = 20_000;
/** How long a program has to put its things away before it is ended for good. */
const GRACE_MS = 15_000;

/** Starts one of the apps in `directory`, which has no `.env` above it to read. */
export function start(name: string, directory: string, env: Environment): Program {
  const child: ChildProcess = spawn(
    process.execPath,
    ["--disable-warning=UNDICI-EHPA", "--import", TSX, app(name)],
    { cwd: directory, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let text = "";
  for (const stream of [child.stdout!, child.stderr!])
    stream.on("data", (chunk: Buffer) => (text = (text + chunk.toString()).slice(-KEPT)));
  let code: number | null | undefined;
  const ended = new Promise<number | null>((resolve) => {
    child.once("error", (error) => {
      text += String(error);
      resolve((code = null));
    });
    child.once("close", (exit) => resolve((code = exit)));
  });
  return {
    output: () => text,
    exitCode: () => code,
    ended,
    async stop() {
      if (code !== undefined) return;
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), GRACE_MS);
      await ended;
      clearTimeout(timer);
    },
  };
}

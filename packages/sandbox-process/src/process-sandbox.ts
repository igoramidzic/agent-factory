/**
 * Sandbox port without a container runtime: a sandbox is a directory on the
 * machine the worker runs on, and a command is a child process of the worker.
 *
 * This is for a worker that is itself inside a disposable container and has no
 * way to start another one (a managed container service such as Cloud Run). The
 * boundary is then the worker's own container, not this adapter:
 *
 *  - commands get a clean environment, never the worker's, so a secret does not
 *    reach them by inheritance; but they run as the worker's user, and a process
 *    that goes looking can read what that user can read;
 *  - sandboxes share the machine's filesystem outside their own directory (the
 *    home directory, /tmp), its network, and its CPU and memory.
 *
 * Use it only where the whole machine is the sandbox. On a laptop or a server
 * with other things on it, use the container adapter.
 */

import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  ExecOptions,
  ExecResult,
  Sandbox,
  SandboxAbandoned,
  SandboxProvider,
  SandboxSpec,
} from "@af/core";
import { run } from "@af/sandbox-docker";
import type { SpawnFn } from "@af/sandbox-docker";

export type ProcessSandboxOptions = {
  /** Where sandbox directories are made. Default: `af-sandboxes` in the temp directory. */
  root?: string;
  /**
   * Environment for every command in every sandbox: what the machine's network
   * needs (a proxy, a certificate bundle's path). Not for secrets.
   */
  env?: Record<string, string>;
  /**
   * Files or directories copied into place when a sandbox is created, e.g. an agent
   * CLI's settings. Targets are paths on this machine: every sandbox sees them.
   */
  files?: readonly { source: string; target: string }[];
  /** Per-stream cap kept in memory; the tail is kept. */
  maxOutputBytes?: number;
};

export class ProcessSandboxError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProcessSandboxError";
  }
}

const NAME_PREFIX = "af-sbx-";
const META_FILE = "meta.json";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// A login shell resets PATH, which would hide the tools the machine's image puts on
// it through its environment. They are put back in front, as the container adapter does.
const LOGIN_COMMAND = 'PATH="$AF_IMAGE_PATH:$PATH"; unset AF_IMAGE_PATH; ';

interface Meta {
  createdAt: number;
  labels: Record<string, string>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Kills a process group: the command, and everything it started that stayed in its session. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

export function createProcessSandboxProvider(options: ProcessSandboxOptions = {}): SandboxProvider {
  const configuredRoot = resolve(options.root ?? join(tmpdir(), "af-sandboxes"));
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
  const sandboxEnv = options.env ?? {};
  for (const key of Object.keys(sandboxEnv)) {
    if (!ENV_NAME.test(key))
      throw new ProcessSandboxError(`Invalid environment variable name "${key}".`);
  }

  // Resolved once: `pwd` in a command prints the real path, and the workdir must match it.
  let rootReady: Promise<string> | undefined;
  const root = (): Promise<string> => {
    rootReady ??= mkdir(configuredRoot, { recursive: true }).then(() => realpath(configuredRoot));
    rootReady.catch(() => (rootReady = undefined));
    return rootReady;
  };

  /** What a command starts from: this machine's basics and nothing the worker was given. */
  const baseEnv = (): Record<string, string> => {
    const user = userInfo().username;
    const path =
      process.env["PATH"] ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    return {
      PATH: path,
      AF_IMAGE_PATH: path,
      HOME: homedir(),
      USER: user,
      LOGNAME: user,
      SHELL: "/bin/bash",
      LANG: process.env["LANG"] ?? "C.UTF-8",
      TMPDIR: tmpdir(),
    };
  };

  async function readMeta(dir: string): Promise<Meta | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(dir, META_FILE), "utf8"));
      if (parsed === null || typeof parsed !== "object") return null;
      const { createdAt, labels } = parsed as Partial<Meta>;
      const kept: Record<string, string> = {};
      for (const [key, value] of Object.entries(labels ?? {})) {
        if (typeof value === "string") kept[key] = value;
      }
      return { createdAt: typeof createdAt === "number" ? createdAt : 0, labels: kept };
    } catch {
      return null;
    }
  }

  // Commands in flight, by sandbox: destroying a sandbox stops what runs in it.
  const running = new Map<string, Set<number>>();

  function makeSandbox(id: string, dir: string, ownHome: boolean): Sandbox {
    const workdir = join(dir, "workspace");
    const resolvePath = (path: string): string => resolve(workdir, path);
    const pids = new Set<number>();
    running.set(id, pids);
    const quiesce = () => {
      for (const pid of pids) killGroup(pid);
      pids.clear();
    };
    let destroyed: Promise<void> | undefined;

    return {
      id,
      workdir,

      async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecResult> {
        const extra = execOptions.env ?? {};
        for (const key of Object.keys(extra)) {
          if (!ENV_NAME.test(key))
            throw new ProcessSandboxError(`Invalid environment variable name "${key}".`);
        }
        const env = {
          ...baseEnv(),
          ...sandboxEnv,
          ...extra,
          // Its own home and temp directory, so tools' caches and settings stay with the sandbox.
          ...(ownHome && {
            HOME: join(dir, "home"),
            TMPDIR: join(dir, "tmp"),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
          }),
        };
        let pid: number | undefined;
        // Its own session and process group, so that a timeout can kill all of it at
        // once, background jobs included. The environment is exactly `env`.
        const spawn: SpawnFn = (file, args) => {
          const child = nodeSpawn(file, [...args], {
            cwd: resolvePath(execOptions.cwd ?? "."),
            env,
            detached: true,
            stdio: ["pipe", "pipe", "pipe"],
          });
          pid = child.pid;
          if (pid !== undefined) pids.add(pid);
          return child;
        };

        try {
          const result = await run(spawn, "bash", ["-lc", LOGIN_COMMAND + command], {
            stdin: execOptions.stdin,
            onOutput: execOptions.onOutput,
            maxOutputBytes,
            signal: execOptions.signal,
            timeoutMs: execOptions.timeoutMs,
            onInterrupt: async () => killGroup(pid),
          });
          return {
            exitCode: result.exitCode,
            stdout: result.stdout.toString("utf8"),
            stderr: result.stderr.toString("utf8"),
            timedOut: result.timedOut,
          };
        } finally {
          // A command may leave a server behind after its shell exits.
          if (pid !== undefined) {
            try {
              process.kill(-pid, 0);
            } catch {
              pids.delete(pid);
            }
          }
        }
      },

      async readFile(path: string): Promise<Uint8Array> {
        const absolute = resolvePath(path);
        try {
          return new Uint8Array(await readFile(absolute));
        } catch (error) {
          throw new ProcessSandboxError(
            `Cannot read ${absolute} in sandbox ${id}: ${message(error)}`,
            { cause: error },
          );
        }
      },

      async writeFile(path: string, data: string | Uint8Array): Promise<void> {
        const absolute = resolvePath(path);
        try {
          await mkdir(dirname(absolute), { recursive: true });
          await writeFile(absolute, data);
        } catch (error) {
          throw new ProcessSandboxError(
            `Cannot write ${absolute} in sandbox ${id}: ${message(error)}`,
            { cause: error },
          );
        }
      },

      quiesce,
      destroy(): Promise<void> {
        destroyed ??= (async () => {
          quiesce();
          running.delete(id);
          await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        })();
        return destroyed;
      },
    };
  }

  return {
    id: "process",
    ignoresImages: true,

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const id = `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const dir = join(await root(), id);
      const meta: Meta = { createdAt: Date.now(), labels: { ...spec.labels } };
      try {
        await mkdir(join(dir, "workspace"), { recursive: true });
        await writeFile(join(dir, META_FILE), JSON.stringify(meta));
        if (spec.ownHome) {
          await mkdir(join(dir, "home"), { mode: 0o700 });
          await mkdir(join(dir, "tmp"), { mode: 0o700 });
        }
        for (const file of options.files ?? []) {
          const target = resolve("/", file.target);
          await mkdir(dirname(target), { recursive: true });
          await cp(file.source, target, { recursive: true, force: true });
        }
      } catch (error) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        throw new ProcessSandboxError(`Could not create sandbox ${id}: ${message(error)}`, {
          cause: error,
        });
      }
      return makeSandbox(id, dir, !!spec.ownHome);
    },

    async cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      const base = await root();
      const entries = await readdir(base, { withFileTypes: true });
      let removed = 0;
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(NAME_PREFIX)) continue;
        const dir = join(base, entry.name);
        const meta = await readMeta(dir);
        // A directory without a usable timestamp cannot be proven young, so it is treated as old.
        const age = meta && meta.createdAt > 0 ? Date.now() - meta.createdAt : Infinity;
        const gone = await abandoned?.(meta?.labels ?? {}, age);
        if (!(gone ?? age >= olderThanMs)) continue;
        // Commands this process started there are stopped; those of a worker that
        // died went with its machine, or are beyond reach here.
        for (const pid of running.get(entry.name) ?? []) killGroup(pid);
        running.delete(entry.name);
        try {
          await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
          removed++;
        } catch {
          // Still in use; the next sweep tries again.
        }
      }
      return removed;
    },
  };
}

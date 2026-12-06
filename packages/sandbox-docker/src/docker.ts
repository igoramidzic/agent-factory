import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type {
  ExecOptions,
  ExecResult,
  Sandbox,
  SandboxAbandoned,
  SandboxProvider,
  SandboxSpec,
} from "@af/core";
import { defaultSpawn, run } from "./process";
import type { RunResult, SpawnFn } from "./process";

export type DockerSandboxOptions = {
  /** Container CLI binary; podman is CLI-compatible for everything used here. */
  runtime?: string;
  /** Default image when SandboxSpec.image is not set. */
  image: string;
  network?: string;
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
  workdir?: string;
  /** Per-stream cap kept in memory; the tail is kept. */
  maxOutputBytes?: number;
  /** Test seam: replaces child_process.spawn. */
  spawn?: SpawnFn;
};

export class SandboxRuntimeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SandboxRuntimeError";
  }
}

const NAME_PREFIX = "af-sbx-";
const FACTORY_LABEL = "agent-factory";
const CREATED_LABEL = "agent-factory.created-at";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The command runs in its own session (setsid) so that, on timeout, the whole process group
// can be killed from outside, including background jobs that were reparented to init and
// would escape a parent/child walk. The pid file lets the kill step find the group.
//
// A login shell resets PATH, which would hide the tools an image puts on it through
// its environment (ENV PATH=... in a Dockerfile). The image's directories are put back
// in front; the login shell's own stay reachable.
const RECORD_AND_RUN =
  'echo $$ > "$1"; shift; command="PATH=\\"\\$AF_IMAGE_PATH:\\$PATH\\"; unset AF_IMAGE_PATH; $1"; AF_IMAGE_PATH="$PATH" exec bash -lc "$command"';
const EXEC_WRAPPER = `if command -v setsid >/dev/null 2>&1; then exec setsid -w bash -c '${RECORD_AND_RUN}' af-inner "$@"; else exec bash -c '${RECORD_AND_RUN}' af-inner "$@"; fi`;
const KILL_TREE = `
pid=$(cat "$1" 2>/dev/null) || exit 0
rm -f "$1"
kill_tree() {
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
  kill -KILL "$1" 2>/dev/null
}
kill_tree "$pid"
kill -KILL -- "-$pid" 2>/dev/null
exit 0
`;

function text(buffer: Buffer): string {
  return buffer.toString("utf8");
}

function describe(result: RunResult): string {
  return text(result.stderr).trim() || text(result.stdout).trim() || `exit code ${result.exitCode}`;
}

export function createDockerSandboxProvider(options: DockerSandboxOptions): SandboxProvider {
  const runtime = options.runtime ?? "docker";
  const spawn = options.spawn ?? defaultSpawn;
  const workdir = posix.resolve("/", options.workdir ?? "/workspace");
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;

  async function cli(
    args: string[],
    runOptions: Parameters<typeof run>[3] = {},
  ): Promise<RunResult> {
    return run(spawn, runtime, args, runOptions);
  }

  async function removeContainer(name: string): Promise<void> {
    const result = await cli(["rm", "-f", name]);
    if (result.exitCode === 0) return;
    const message = describe(result);
    // --rm containers can vanish between the check and the removal.
    if (/no such|not found|no container|already in progress|does not exist/i.test(message)) return;
    throw new SandboxRuntimeError(`${runtime} rm failed for ${name}: ${message}`);
  }

  function makeSandbox(name: string): Sandbox {
    const resolvePath = (path: string): string => posix.resolve(workdir, path);
    let destroyed: Promise<void> | undefined;

    return {
      id: name,
      workdir,

      async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecResult> {
        const env = execOptions.env ?? {};
        const args = ["exec", "-i", "--workdir", resolvePath(execOptions.cwd ?? ".")];
        for (const key of Object.keys(env)) {
          if (!ENV_NAME.test(key))
            throw new SandboxRuntimeError(`Invalid environment variable name "${key}".`);
          // Name only: the value travels in the CLI process's environment, not its argv.
          args.push("--env", key);
        }
        const pidFile = `/tmp/af-exec-${randomUUID()}.pid`;
        args.push(name, "bash", "-c", EXEC_WRAPPER, "af-exec", pidFile, command);

        const result = await cli(args, {
          env,
          stdin: execOptions.stdin,
          maxOutputBytes,
          signal: execOptions.signal,
          timeoutMs: execOptions.timeoutMs,
          onInterrupt: async () => {
            await cli(["exec", name, "bash", "-c", KILL_TREE, "af-kill", pidFile]);
          },
        });
        return {
          exitCode: result.exitCode,
          stdout: text(result.stdout),
          stderr: text(result.stderr),
          timedOut: result.timedOut,
        };
      },

      async readFile(path: string): Promise<Uint8Array> {
        const absolute = resolvePath(path);
        // Uncapped: callers (patch capture) enforce their own size limits on the bytes.
        const result = await cli(["exec", name, "cat", "--", absolute]);
        if (result.exitCode !== 0) {
          throw new SandboxRuntimeError(
            `Cannot read ${absolute} in sandbox ${name}: ${describe(result)}`,
          );
        }
        return new Uint8Array(result.stdout);
      },

      async writeFile(path: string, data: string | Uint8Array): Promise<void> {
        const absolute = resolvePath(path);
        const result = await cli(
          [
            "exec",
            "-i",
            name,
            "sh",
            "-c",
            'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"',
            "af-write",
            absolute,
          ],
          { stdin: data },
        );
        if (result.exitCode !== 0) {
          throw new SandboxRuntimeError(
            `Cannot write ${absolute} in sandbox ${name}: ${describe(result)}`,
          );
        }
      },

      destroy(): Promise<void> {
        destroyed ??= removeContainer(name);
        return destroyed;
      },
    };
  }

  return {
    id: "docker",

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const name = `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const args = ["run", "-d", "--rm", "--name", name];
      for (const [key, value] of Object.entries(spec.labels ?? {})) {
        if (key === FACTORY_LABEL || key === CREATED_LABEL || key.includes("=") || key === "")
          continue;
        args.push("--label", `${key}=${value}`);
      }
      args.push(
        "--label",
        `${FACTORY_LABEL}=1`,
        "--label",
        `${CREATED_LABEL}=${Date.now()}`,
        "--init",
        "--network",
        options.network ?? "bridge",
        "--pids-limit",
        String(options.pidsLimit ?? 1024),
        // No capabilities, no privilege escalation, and deliberately no mounts or env.
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
      );
      if (options.memory) args.push("--memory", options.memory);
      if (options.cpus) args.push("--cpus", options.cpus);
      // No --workdir here: podman refuses to start when it does not exist yet, unlike docker.
      // Every exec passes its own --workdir, and the directory is created right after start.
      args.push(spec.image ?? options.image, "sleep", "infinity");

      const started = await cli(args);
      if (started.exitCode !== 0) {
        throw new SandboxRuntimeError(`${runtime} run failed: ${describe(started)}`);
      }

      const sandbox = makeSandbox(name);
      const prepared = await cli([
        "exec",
        name,
        "sh",
        "-c",
        'mkdir -p -- "$1" && find "$1" -mindepth 1 -delete',
        "af-prepare",
        workdir,
      ]);
      if (prepared.exitCode !== 0) {
        await sandbox.destroy().catch(() => undefined);
        throw new SandboxRuntimeError(
          `Could not prepare ${workdir} in ${name}: ${describe(prepared)}`,
        );
      }
      return sandbox;
    },

    cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      return cleanupOrphans({ runtime, olderThanMs, abandoned, spawn });
    },
  };
}

export type CleanupOrphansOptions = {
  runtime?: string;
  /** Remove factory containers created at least this long ago. */
  olderThanMs: number;
  /** Also remove a younger container when this says its owner is gone. */
  abandoned?: SandboxAbandoned;
  spawn?: SpawnFn;
  now?: () => number;
};

function parseLabels(json: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== "object") return {};
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") labels[key] = value;
    }
    return labels;
  } catch {
    return {};
  }
}

/** For worker startup: removes factory containers a crashed worker left behind. */
export async function cleanupOrphans(options: CleanupOrphansOptions): Promise<number> {
  const runtime = options.runtime ?? "docker";
  const spawn = options.spawn ?? defaultSpawn;
  const now = options.now ?? Date.now;

  const listed = await run(spawn, runtime, [
    "ps",
    "-a",
    "-q",
    "--no-trunc",
    "--filter",
    `label=${FACTORY_LABEL}=1`,
  ]);
  if (listed.exitCode !== 0) {
    throw new SandboxRuntimeError(`${runtime} ps failed: ${describe(listed)}`);
  }
  const ids = text(listed.stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let removed = 0;
  for (const id of ids) {
    const inspected = await run(spawn, runtime, [
      "inspect",
      "--format",
      "{{json .Config.Labels}}",
      id,
    ]);
    if (inspected.exitCode !== 0) continue; // already gone
    const labels = parseLabels(text(inspected.stdout));
    const createdAt = Number(labels[CREATED_LABEL]);
    // A container without a usable timestamp cannot be proven young, so it is treated as old.
    const age =
      Number.isFinite(createdAt) && createdAt > 0 ? now() - createdAt : Number.POSITIVE_INFINITY;
    if (age < options.olderThanMs) {
      if (!options.abandoned) continue;
      delete labels[FACTORY_LABEL];
      delete labels[CREATED_LABEL];
      if (!(await options.abandoned(labels, age))) continue;
    }
    const rm = await run(spawn, runtime, ["rm", "-f", id]);
    if (rm.exitCode === 0) removed++;
  }
  return removed;
}

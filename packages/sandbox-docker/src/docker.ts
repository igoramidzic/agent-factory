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

type RuntimeOptions = {
  /** Container CLI binary; podman is CLI-compatible for everything used here. */
  runtime?: string;
  /** Keep independent factories on the same runtime out of each other's sweeps. */
  factoryId?: string;
  /** Test seam: replaces child_process.spawn. */
  spawn?: SpawnFn;
};

export type DockerSandboxOptions = RuntimeOptions & {
  /** Default image when SandboxSpec.image is not set. */
  image: string;
  network?: string;
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
  workdir?: string;
  /**
   * Environment for every command in every sandbox: what the machine's network
   * needs (a proxy, a certificate bundle's path). Not for secrets: repository
   * code run by a task can read it.
   */
  env?: Record<string, string>;
  /**
   * Host files or directories copied into each sandbox when it is created, e.g. a
   * certificate bundle. Changes in the sandbox leave the original intact.
   */
  files?: readonly { source: string; target: string }[];
  /**
   * Named volumes in `name:/path/in/container` form. Task code can read and write their contents.
   */
  volumes?: readonly string[];
  /** Per-stream cap kept in memory; the tail is kept. */
  maxOutputBytes?: number;
};

export class SandboxRuntimeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SandboxRuntimeError";
  }
}

const NAME_PREFIX = "af-sbx-";
const FACTORY_LABEL = "agent-factory";
const factoryLabel = ({ factoryId = "1" }: RuntimeOptions) => `${FACTORY_LABEL}=${factoryId}`;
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
/** Stops the command whose pid is in the file `$1`, and everything it started. */
export const KILL_TREE = `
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

/** A named volume and an absolute path inside the container; never a host path. */
const VOLUME = /^[A-Za-z0-9][A-Za-z0-9_.-]*:\/[^:]*$/;

function text(buffer: Buffer): string {
  return buffer.toString("utf8");
}

function describe(result: RunResult): string {
  return text(result.stderr).trim() || text(result.stdout).trim() || `exit code ${result.exitCode}`;
}

export function createDockerSandboxProvider(options: DockerSandboxOptions): SandboxProvider {
  const runtime = options.runtime ?? "docker";
  const spawn = options.spawn ?? defaultSpawn;
  const scope = { runtime, spawn, factoryId: options.factoryId };
  const defaultWorkdir = posix.resolve("/", options.workdir ?? "/workspace");
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
  const volumes = options.volumes ?? [];
  for (const volume of volumes) {
    if (!VOLUME.test(volume)) {
      throw new SandboxRuntimeError(
        `Invalid sandbox volume "${volume}": expected name:/path/in/container, with a named volume.`,
      );
    }
  }

  async function cli(
    args: string[],
    runOptions: Parameters<typeof run>[3] = {},
  ): Promise<RunResult> {
    return run(spawn, runtime, args, runOptions);
  }

  async function removeContainer(name: string): Promise<void> {
    // --volumes: the workdir's volume goes with the container on every path. --rm
    // alone leaves it behind when the container is removed while it still runs.
    const result = await cli(["rm", "-f", "--volumes", name], { timeoutMs: 15000 });
    if (result.exitCode === 0) return;
    const message = describe(result);
    // --rm containers can vanish between the check and the removal.
    if (/no such|not found|no container|already in progress|does not exist/i.test(message)) return;
    throw new SandboxRuntimeError(`${runtime} rm failed for ${name}: ${message}`);
  }

  function makeSandbox(name: string, workdir: string): Sandbox {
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
          onOutput: execOptions.onOutput,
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

      destroy(): Promise<void> {
        destroyed ??= removeContainer(name);
        return destroyed;
      },
    };
  }

  return {
    id: "docker",
    offline: options.network === "none",

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const name = `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const workdir = defaultWorkdir;
      const args = ["run", "-d", "--rm", "--name", name];
      for (const [key, value] of Object.entries(spec.labels ?? {})) {
        if (key === FACTORY_LABEL || key === CREATED_LABEL || key.includes("=") || key === "")
          continue;
        args.push("--label", `${key}=${value}`);
      }
      const created = Date.now();
      args.push(
        "--label",
        factoryLabel(scope),
        "--label",
        `${CREATED_LABEL}=${created}`,
        "--init",
        "--network",
        options.network ?? "bridge",
        "--pids-limit",
        String(options.pidsLimit ?? 1024),
        // No capabilities, no privilege escalation, and no mount of anything on the
        // host: only the named volumes the operator configured, if any.
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
      );
      for (const volume of volumes) args.push("--volume", volume);
      // The workdir is a volume of the container's own, made by the runtime and
      // removed with the container. An image that runs as someone other than root
      // could not create a directory at the top of its filesystem itself.
      if (!volumes.some((volume) => posix.resolve("/", volume.split(":")[1] ?? "") === workdir)) {
        args.push("--volume", workdir);
      }
      const containerEnv = options.env ?? {};
      for (const key of Object.keys(containerEnv)) {
        if (!ENV_NAME.test(key))
          throw new SandboxRuntimeError(`Invalid environment variable name "${key}".`);
        // Name only, as for exec: the value never appears in a process listing.
        args.push("--env", key);
      }
      if (options.memory) args.push("--memory", options.memory);
      if (options.cpus) args.push("--cpus", options.cpus);
      // No --workdir here: podman refuses to start when it does not exist yet, unlike docker.
      // Every exec passes its own --workdir, and the directory is created right after start.
      args.push(spec.image ?? options.image, "sleep", "infinity");

      const started = await cli(args, { env: containerEnv, signal: spec.signal });
      if (started.exitCode !== 0) {
        // A stopped start may still have made the container.
        if (started.aborted) await removeContainer(name).catch(() => undefined);
        throw new SandboxRuntimeError(`${runtime} run failed: ${describe(started)}`);
      }

      const sandbox = makeSandbox(name, workdir);
      // Writing a file is the test: the image's user has to be able to work there.
      const prepare = () =>
        cli(
          [
            "exec",
            name,
            "sh",
            "-c",
            'mkdir -p -- "$1" && find "$1" -mindepth 1 -delete && touch -- "$1/.af-probe" && rm -f -- "$1/.af-probe"',
            "af-prepare",
            workdir,
          ],
          { signal: spec.signal },
        );
      let prepared = await prepare();
      if (prepared.exitCode !== 0) {
        // The image's user may not write there (docker hands a new volume to root).
        // Root owns the directory, so it can open it up without any capability.
        await cli([
          "exec",
          "--user",
          "0",
          name,
          "sh",
          "-c",
          'mkdir -p -- "$1" && chmod 1777 -- "$1"',
          "af-prepare-root",
          workdir,
        ]);
        prepared = await prepare();
      }
      if (prepared.exitCode !== 0) {
        await sandbox.destroy().catch(() => undefined);
        throw new SandboxRuntimeError(
          `Could not prepare ${workdir} in ${name}: ${describe(prepared)}. The image's user cannot write there; check which user the sandbox image (AF_SANDBOX_IMAGE) runs as.`,
        );
      }
      for (const file of options.files ?? []) {
        const target = posix.resolve("/", file.target);
        const made = await cli(["exec", name, "mkdir", "-p", "--", posix.dirname(target)]);
        const copied =
          made.exitCode === 0 ? await cli(["cp", file.source, `${name}:${target}`]) : made;
        if (copied.exitCode !== 0) {
          await sandbox.destroy().catch(() => undefined);
          throw new SandboxRuntimeError(
            `Could not copy ${file.source} to ${target} in the sandbox: ${describe(copied)}`,
          );
        }
      }
      return sandbox;
    },

    async cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      return cleanupOrphans({ ...scope, olderThanMs, abandoned });
    },
  };
}

export type CleanupOrphansOptions = RuntimeOptions & {
  /** Remove factory containers created at least this long ago. */
  olderThanMs: number;
  /** Also remove a younger container when this says its owner is gone. */
  abandoned?: SandboxAbandoned;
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

/** Removes the factory's containers that a crashed service left behind. */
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
    `label=${factoryLabel(options)}`,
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
    delete labels[FACTORY_LABEL];
    delete labels[CREATED_LABEL];
    const gone = await options.abandoned?.(labels, age);
    if (!(gone ?? age >= options.olderThanMs)) continue;
    const rm = await run(spawn, runtime, ["rm", "-f", "--volumes", id]);
    if (rm.exitCode === 0) removed++;
  }
  return removed;
}

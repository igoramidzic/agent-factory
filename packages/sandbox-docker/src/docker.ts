import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type {
  ExecOptions,
  ExecResult,
  Sandbox,
  SandboxAbandoned,
  SandboxInfo,
  SandboxProvider,
  SandboxSpec,
} from "@af/core";
import { privateNetworkArgs, preparedCache, PREPARED, type PreparedPolicy } from "./prepared";
import { SERVICE_PARENT, testServices } from "./services";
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
  /** Optional immutable, same-daemon, private environment preparations. */
  preparedCache?: PreparedPolicy;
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
const SEED_LABEL = "agent-factory.seed-v1";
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

  const cache =
    options.preparedCache &&
    preparedCache(cli, options.factoryId ?? "1", options.preparedCache, runtime, defaultWorkdir);

  // Keep the same absolute project path during setup and execution. Virtual
  // environments, NuGet assets and other tools record it at install time.
  // Remap only this factory's stopped seed workdir into /af-seed for copying.
  async function seedVolume(id: string, signal?: AbortSignal): Promise<string> {
    if (/^af-sbx-[a-f0-9]{16}$/.test(id)) {
      const inspected = await cli(
        [
          "inspect",
          "--format",
          "{{.State.Running}}{{println}}{{json .Config.Labels}}{{println}}{{json .Mounts}}",
          id,
        ],
        { timeoutMs: 15000, signal },
      );
      const [running, raw, mounts] = text(inspected.stdout).split("\n");
      const labels = parseLabels(raw ?? "");
      const factory = options.factoryId ?? "1";
      if (
        inspected.exitCode === 0 &&
        running === "false" &&
        (labels[SEED_LABEL] === factory || labels[PREPARED] === factory)
      ) {
        const volumes: unknown = JSON.parse(mounts ?? "null");
        if (Array.isArray(volumes))
          for (const entry of volumes) {
            const { Name, Destination, Type } = asRecord(entry);
            if (
              Destination === defaultWorkdir &&
              Type === "volume" &&
              typeof Name === "string" &&
              /^[a-f0-9]{64}$/.test(Name)
            )
              return Name;
          }
      }
    }
    throw new SandboxRuntimeError("Invalid workspace");
  }

  function makeSandbox(
    name: string,
    workdir: string,
    isolated: boolean,
    prepared?: { created: number } | { restored: string },
    serviceLabels?: string[],
  ): Sandbox {
    const resolvePath = (path: string): string => posix.resolve(workdir, path);
    let destroyed: Promise<void> | undefined;
    let frozen = false;
    const services =
      serviceLabels && testServices(cli, removeContainer, runtime, name, serviceLabels);

    return {
      id: name,
      workdir,
      ...(services && { startServices: services.startServices }),
      async freeze() {
        await services?.close();
        const stopped = await cli(["kill", name], { timeoutMs: 15000 });
        if (stopped.exitCode !== 0) throw new SandboxRuntimeError("Could not freeze workspace");
        frozen = true;
      },
      ...(prepared &&
        cache?.enabled && {
          async retainPrepared(key: string) {
            if (destroyed) return false;
            if ("restored" in prepared) return key === prepared.restored;
            if (!frozen || !(await cache.save(name, key, prepared.created).catch(() => false)))
              return false;
            destroyed = removeContainer(name);
            await destroyed;
            return true;
          },
        }),

      async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecResult> {
        if (execOptions.exchange && (!prepared || !("created" in prepared) || frozen || destroyed))
          throw new SandboxRuntimeError("Input exchange requires a live private preparation.");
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
          exchange: execOptions.exchange,
          onOutput: execOptions.onOutput,
          maxOutputBytes,
          signal: execOptions.signal,
          timeoutMs: execOptions.timeoutMs,
          onInterrupt: async () => {
            if (isolated) {
              await cli(["kill", name], { timeoutMs: 5000 });
              return;
            }
            await cli(["exec", name, "bash", "-c", KILL_TREE, "af-kill", pidFile]);
          },
        });
        // SIGKILL can surface as 137 through a shell or 9 through setsid -w.
        // Neither exit code alone confirms that the kernel ran out of memory.
        // Only disposable command copies run a single user operation. Read their
        // own cgroup directly, outside the login shell and the command's streams.
        let oomKilled = false;
        if (isolated && !prepared && (result.exitCode === 137 || result.exitCode === 9)) {
          const events = await cli(
            ["exec", name, "/bin/cat", "/proc/self/cgroup", "/sys/fs/cgroup/memory.events"],
            { timeoutMs: 3000, maxOutputBytes: 4096, signal: execOptions.signal },
          ).catch(() => undefined);
          if (events?.exitCode === 0) {
            const counters = text(events.stdout);
            oomKilled = counters.startsWith("0::/\n") && /^oom_kill [1-9]\d*$/m.test(counters);
          }
        }
        return {
          ...(oomKilled && { oomKilled: true as const }),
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
        destroyed ??= services
          ? services.close().finally(() => removeContainer(name))
          : removeContainer(name);
        return destroyed;
      },
    };
  }

  return {
    id: "docker",

    ...(cache?.enabled && {
      async restorePrepared(key: string, image: string, signal?: AbortSignal) {
        const id = await cache.find(key, image, signal).catch(() => undefined);
        return id ? makeSandbox(id, defaultWorkdir, true, { restored: key }) : undefined;
      },
    }),

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const name = `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const isolated = spec.privateWorkspace;
      const workdir = defaultWorkdir;
      const args = ["run", "-d", ...(isolated === "prepare" ? [] : ["--rm"]), "--name", name];
      if (isolated) {
        args.push(...privateNetworkArgs(runtime));
        // Suppress tool bootstrapping in both preparation and command copies.
        args.push(
          "--env",
          "COREPACK_ENABLE_NETWORK=0",
          "--env",
          "PNPM_CONFIG_PM_ON_FAIL=error",
          "--env",
          "npm_config_manage_package_manager_versions=false",
          "--env",
          "PNPM_CONFIG_OFFLINE=true",
          "--env",
          "PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false",
          "--env",
          "npm_config_verify_deps_before_run=false",
          "--entrypoint",
          "sleep",
        );
        if (isolated === "prepare")
          args.push("--label", SEED_LABEL + "=" + (options.factoryId ?? "1"));
        else {
          const volume = await seedVolume(isolated.seed, spec.signal);
          args.push("--volume", volume + ":/af-seed:ro,nocopy");
        }
      }
      for (const [key, value] of Object.entries(spec.labels ?? {})) {
        if (
          key === FACTORY_LABEL ||
          key === CREATED_LABEL ||
          key === PREPARED ||
          key === SEED_LABEL ||
          key === SERVICE_PARENT ||
          key.includes("=") ||
          key === ""
        )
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
        isolated ? "none" : (options.network ?? "bridge"),
        "--pids-limit",
        String(options.pidsLimit ?? 1024),
        // No capabilities, no privilege escalation, and no mount of anything on the
        // host: only the named volumes the operator configured, if any.
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
      );
      if (!isolated) for (const volume of volumes) args.push("--volume", volume);
      // The workdir is a volume of the container's own, made by the runtime and
      // removed with the container. An image that runs as someone other than root
      // could not create a directory at the top of its filesystem itself.
      if (
        isolated ||
        !volumes.some((volume) => posix.resolve("/", volume.split(":")[1] ?? "") === workdir)
      ) {
        args.push("--volume", workdir);
      }
      const containerEnv = isolated ? {} : (options.env ?? {});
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
      args.push(spec.image ?? options.image, ...(isolated ? [] : ["sleep"]), "infinity");

      const started = await cli(args, {
        env: containerEnv,
        ...(isolated && { timeoutMs: 120000, signal: spec.signal }),
      });
      if (started.exitCode !== 0) {
        if (isolated) await removeContainer(name).catch(() => undefined);
        throw new SandboxRuntimeError(`${runtime} run failed: ${describe(started)}`);
      }

      const sandbox = makeSandbox(
        name,
        workdir,
        !!isolated,
        isolated === "prepare" ? { created } : undefined,
        isolated
          ? [
              "--label",
              factoryLabel(scope),
              "--label",
              CREATED_LABEL + "=" + created,
              "--label",
              "agent-factory.private=true",
              ...["agent-factory.task", "agent-factory.worker"].flatMap((key) =>
                spec.labels?.[key] ? ["--label", key + "=" + spec.labels[key]] : [],
              ),
            ]
          : undefined,
      );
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
          isolated ? { signal: spec.signal, timeoutMs: 15000 } : {},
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
      for (const file of isolated ? [] : (options.files ?? [])) {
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
      if (typeof isolated === "object") {
        const copy = await sandbox
          .exec("cp -a /af-seed/. .", { timeoutMs: 90000, signal: spec.signal })
          .catch(() => null);
        if (copy?.exitCode !== 0) {
          await sandbox.destroy();
          throw new SandboxRuntimeError("Could not restore workspace");
        }
      }
      return sandbox;
    },

    async list(): Promise<SandboxInfo[]> {
      return listSandboxes(scope);
    },

    async remove(id: string): Promise<boolean> {
      // Only what this provider made: never an arbitrary container by name.
      const known = await listSandboxes({ ...scope, stats: false });
      const found = known.find((sandbox) => sandbox.id === id);
      if (!found) return false;
      for (const child of known.filter((s) => s.labels[SERVICE_PARENT] === id))
        await removeContainer(child.id);
      await removeContainer(found.id);
      return true;
    },

    async cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      const orphans = await cleanupOrphans({ ...scope, olderThanMs, abandoned });
      return orphans + (cache ? await cache.cleanup() : 0);
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

const UNITS: Record<string, number> = {
  b: 1 / (1024 * 1024),
  kb: 1 / 1000,
  kib: 1 / 1024,
  mb: 1,
  mib: 1,
  gb: 1000,
  gib: 1024,
  tb: 1_000_000,
  tib: 1024 * 1024,
};

/** `12.5MiB`, `1.2GB`, `512kB`: megabytes, or null when it is not a size. */
export function parseSizeMb(text: string): number | null {
  const match = /^([\d.]+)\s*([a-z]+)$/i.exec(text.trim());
  const unit = match?.[2] ? UNITS[match[2].toLowerCase()] : undefined;
  const value = Number(match?.[1]);
  if (unit === undefined || !Number.isFinite(value)) return null;
  return Math.round(value * unit * 10) / 10;
}

/**
 * Every container the factory made that still exists, newest first, with live CPU
 * and memory for the running ones when the runtime can report them.
 */
export async function listSandboxes(
  options: RuntimeOptions & { stats?: boolean },
): Promise<SandboxInfo[]> {
  const runtime = options.runtime ?? "docker";
  const spawn = options.spawn ?? defaultSpawn;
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
  if (ids.length === 0) return [];

  // Without --format both runtimes print a JSON array with the same fields used here.
  const inspected = await run(spawn, runtime, ["inspect", ...ids]);
  let containers: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(text(inspected.stdout) || "[]");
    if (Array.isArray(parsed)) containers = parsed;
  } catch {
    // A container vanished mid-listing and the runtime printed no JSON: nothing to show.
  }

  const sandboxes: SandboxInfo[] = [];
  for (const entry of containers) {
    const container = asRecord(entry);
    const config = asRecord(container["Config"]);
    const labels = parseLabels(JSON.stringify(config["Labels"] ?? {}));
    const stamp = Number(labels[CREATED_LABEL]);
    const created =
      Number.isFinite(stamp) && stamp > 0
        ? new Date(stamp)
        : typeof container["Created"] === "string"
          ? new Date(container["Created"])
          : null;
    delete labels[FACTORY_LABEL];
    delete labels[CREATED_LABEL];
    const name = typeof container["Name"] === "string" ? container["Name"].replace(/^\//, "") : "";
    if (!name) continue;
    const image = config["Image"] ?? container["ImageName"];
    const status = asRecord(container["State"])["Status"];
    sandboxes.push({
      id: name,
      image: typeof image === "string" ? image : "",
      labels,
      status: typeof status === "string" ? status : "unknown",
      createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
      cpuPercent: null,
      memUsedMb: null,
      memLimitMb: null,
    });
  }
  sandboxes.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));

  const running = sandboxes.filter((sandbox) => sandbox.status === "running");
  if (options.stats !== false && running.length > 0) {
    const stats = await run(spawn, runtime, [
      "stats",
      "--no-stream",
      "--format",
      "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}",
      ...running.map((sandbox) => sandbox.id),
    ]).catch(() => null);
    // Best effort: rootless runtimes without cgroup access cannot report usage.
    for (const line of stats?.exitCode === 0 ? text(stats.stdout).split("\n") : []) {
      const [name, cpu, memory] = line.trim().split("|");
      const sandbox = running.find((candidate) => candidate.id === name);
      if (!sandbox) continue;
      const percent = Number.parseFloat(cpu ?? "");
      sandbox.cpuPercent = Number.isFinite(percent) ? percent : null;
      const [used, limit] = (memory ?? "").split("/");
      sandbox.memUsedMb = parseSizeMb(used ?? "");
      sandbox.memLimitMb = parseSizeMb(limit ?? "");
    }
  }
  return sandboxes;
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
    `label=${factoryLabel(options)}`,
  ]);
  if (listed.exitCode !== 0) {
    throw new SandboxRuntimeError(`${runtime} ps failed: ${describe(listed)}`);
  }
  const ids = text(listed.stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // Podman requires containers sharing a namespace to go before their owner.
  const services: string[] = [];
  const owners: string[] = [];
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
    (labels[SERVICE_PARENT] ? services : owners).push(id);
  }
  let removed = 0;
  for (const id of [...services, ...owners]) {
    const rm = await run(spawn, runtime, ["rm", "-f", "--volumes", id]);
    if (rm.exitCode === 0) removed++;
  }
  return removed;
}

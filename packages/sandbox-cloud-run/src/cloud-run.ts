/**
 * Sandbox port on Cloud Run sandboxes (Preview): each sandbox is a container of
 * its own, started from a sandbox template by the `sandbox` CLI that Cloud Run
 * mounts into a service deployed with the sandbox launcher. There is no other
 * interface: no REST API and no client library.
 *
 * What the boundary is, as Google documents it:
 *
 *  - a template sandbox runs from the template's image, not the service's files;
 *  - it gets none of the service's environment and no metadata server, so no
 *    service identity;
 *  - it has no network unless started with --allow-egress, which is all or
 *    nothing: every address the service can reach, internal ones included.
 *
 * Sandboxes share the instance's CPU and memory, and their files live in memory.
 * They are lost with the instance, and so are the records kept here.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ExecOptions,
  ExecResult,
  Sandbox,
  SandboxAbandoned,
  SandboxProvider,
  SandboxSpec,
} from "@af/core";
import { defaultSpawn, run } from "@af/sandbox-docker";
import type { RunOptions, RunResult, SpawnFn } from "@af/sandbox-docker";

/** Where Cloud Run mounts the CLI in a container that has the sandbox launcher. */
export const CLOUD_RUN_SANDBOX_BIN = "/usr/local/gcp/bin/sandbox";

/** Built from deploy/sandbox/tcp-mss.c, which says what it is for. */
const PACKET_LIBRARY = "/usr/local/lib/af-tcp-mss.so";

export type CloudRunSandboxOptions = {
  /** The sandbox template, by the name it has in the service's configuration. */
  template: string;
  /**
   * Templates by the image a sandbox is asked for, for deployments that declare
   * one template per toolchain. An image that is not listed gets `template`.
   */
  templates?: Readonly<Record<string, string>>;
  /** Start sandboxes with outbound network. Off: no network at all. */
  egress?: boolean;
  /** Where this provider records the sandboxes it made: a directory on this instance. */
  root: string;
  workdir?: string;
  /** Used when the image's user cannot write to `workdir`. */
  fallbackWorkdir?: string;
  /** How long a started sandbox may take to accept its first command. */
  readyMs?: number;
  /**
   * Environment for every command in every sandbox: what the network needs (a
   * proxy, a certificate bundle's path). Not for secrets.
   */
  env?: Record<string, string>;
  /** Per-stream cap kept in memory; the tail is kept. */
  maxOutputBytes?: number;
  /** The CLI. Default: where Cloud Run mounts it. */
  bin?: string;
  /** The library that keeps a sandbox's packets small. Default: where the Dockerfile builds it. */
  packetLibrary?: string;
  /** Test seam: replaces child_process.spawn. */
  spawn?: SpawnFn;
};

export class CloudRunSandboxError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CloudRunSandboxError";
  }
}

const NAME_PREFIX = "af-sbx-";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TEMPLATE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The CLI could not run the command, or its outcome is unknown: what `docker exec` reports too. */
const CLI_FAILED = 125;

// The command runs in its own session so that a timeout can kill all of it from
// outside, background jobs included; the pid file lets the kill step find it.
// A login shell resets PATH, so the image's own directories are put back in front.
const RECORD_AND_RUN =
  'echo $$ > "$1"; command="PATH=\\"\\$AF_IMAGE_PATH:\\$PATH\\"; unset AF_IMAGE_PATH; $2"; AF_IMAGE_PATH="$PATH" exec bash -lc "$command"';
// The CLI reports every failure as exit status 1, so the command's own status is
// left in a file for the caller to fetch. A sandbox inherits no environment:
// PATH and HOME get a value when the image gives none. The sandbox's user need not
// be the image's, so a HOME it cannot write to is replaced too.
const EXEC_WRAPPER = `
export PATH="\${PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
export HOME="\${HOME:-/tmp/af-home}"
mkdir -p -- "$HOME" 2>/dev/null
[ -w "$HOME" ] || { export HOME=/tmp/af-home; mkdir -p -- "$HOME"; }
[ -z "\${5:-}" ] || [ ! -e "$5" ] || export LD_PRELOAD="$5\${LD_PRELOAD:+ $LD_PRELOAD}"
if cd -- "$3"; then
  if command -v setsid >/dev/null 2>&1; then setsid -w bash -c '${RECORD_AND_RUN}' af-inner "$1" "$4"
  else bash -c '${RECORD_AND_RUN}' af-inner "$1" "$4"; fi
  code=$?
  # The pid file is gone when the command was killed from outside: nobody asks then.
  [ "$code" -eq 0 ] || [ ! -e "$1" ] || echo "$code" > "$2"
  rm -f -- "$1"
else
  code=126
  echo "$code" > "$2"
fi
exit "$code"
`;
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
// Kept only if it loads without a word: the loader would otherwise complain in the
// output of every command.
const ADD_LIBRARY = `
cat > "$1" && said=$(LD_PRELOAD="$1" /bin/sh -c : 2>&1) && [ -z "$said" ] && exit 0
rm -f -- "$1"
echo "\${said:-could not be loaded}" >&2
exit 1
`;
// What a sandbox runs while it waits for commands. Without one it would run the
// image's own program, and stop taking commands when that program ends.
const IDLE = ["/bin/sh", "-c", "while :; do sleep 3600; done"];
/** Printed first, so a script that ran and failed differs from one that never ran. */
const READY = "af-ready";
const WORKDIR = "af-workdir=";
const ABOUT = "af-about=";
// The image's user may not be allowed to make a directory at the top of the
// filesystem, or to write to one that is already there. Cloud Run sandboxes
// document passwordless sudo for that user. Where that fails too, a directory
// under /tmp serves as well: sandbox files live in memory either way.
const PREPARE = `
echo ${READY}
[ -w "\${HOME:-/nonexistent}" ] && home=writable || home="not writable"
echo "${ABOUT}user $(id -u):$(id -g), home \${HOME:-unset} ($home)"
usable() { mkdir -p -- "$1" && touch -- "$1/.af-probe" && rm -f -- "$1/.af-probe"; }
own() { sudo -n mkdir -p -- "$1" && sudo -n chown "$(id -u):$(id -g)" -- "$1"; }
usable "$1" 2>/dev/null || { own "$1" 2>/dev/null; usable "$1"; } || { shift; usable "$1"; } || exit 1
echo "${WORKDIR}$1"
`;

interface Meta {
  createdAt: number;
  labels: Record<string, string>;
}

function text(buffer: Buffer): string {
  return buffer.toString("utf8");
}

function describe(result: RunResult): string {
  return text(result.stderr).trim() || text(result.stdout).trim() || `exit code ${result.exitCode}`;
}

export function createCloudRunSandboxProvider(options: CloudRunSandboxOptions): SandboxProvider {
  const bin = options.bin ?? CLOUD_RUN_SANDBOX_BIN;
  const spawn = options.spawn ?? defaultSpawn;
  const workdir = posix.resolve("/", options.workdir ?? "/workspace");
  const fallbackWorkdir = posix.resolve("/", options.fallbackWorkdir ?? "/tmp/af-workspace");
  const readyMs = options.readyMs ?? 10_000;
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
  const sandboxEnv = options.env ?? {};
  const templates = new Map(Object.entries(options.templates ?? {}));
  for (const name of [options.template, ...templates.values()]) {
    if (!TEMPLATE_NAME.test(name))
      throw new CloudRunSandboxError(`Invalid sandbox template name "${name}".`);
  }
  for (const key of Object.keys(sandboxEnv)) {
    if (!ENV_NAME.test(key))
      throw new CloudRunSandboxError(`Invalid environment variable name "${key}".`);
  }

  const cli = (args: string[], runOptions: RunOptions = {}): Promise<RunResult> =>
    run(spawn, bin, args, runOptions);
  /** A command inside a sandbox, started in a directory that always exists. */
  const inside = (id: string, command: string[], runOptions: RunOptions = {}) =>
    cli(
      [
        "exec",
        ...(runOptions.stdin === undefined ? ["--stdin=false"] : []),
        "--workdir=/",
        id,
        "--",
        ...command,
      ],
      runOptions,
    );
  const record = (id: string) => join(options.root, `${id}.json`);

  async function readMeta(file: string): Promise<Meta | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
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

  async function removeSandbox(id: string): Promise<void> {
    const deleted = await cli(["delete", "--force", id], { timeoutMs: 30000 });
    if (deleted.exitCode !== 0) {
      // The CLI also exits 1 for a sandbox that is already gone. One that still
      // answers was not removed, and it holds the instance's memory.
      const alive = await inside(id, ["/bin/true"], { timeoutMs: 15000 });
      if (alive.exitCode === 0) {
        throw new CloudRunSandboxError(`sandbox delete failed for ${id}: ${describe(deleted)}`);
      }
    }
    await rm(record(id), { force: true });
  }

  /**
   * `run --detach` can return before the sandbox takes commands. Wait for the first
   * one to run, then settle on a directory. Returns why it failed, or the directory.
   */
  async function prepare(id: string, { signal, onStep }: SandboxSpec) {
    const started = Date.now();
    let tries = 0;
    let first: string | undefined;
    const command = ["/bin/sh", "-c", PREPARE, "af-prepare", workdir, fallbackWorkdir];
    const deadline = Date.now() + readyMs;
    for (let wait = 100; ; wait = Math.min(wait * 2, 1000)) {
      const result = await inside(id, command, { signal, timeoutMs: 30000 });
      const lines = text(result.stdout).split("\n");
      const value = (name: string) =>
        lines.findLast((l) => l.startsWith(name))?.slice(name.length) || undefined;
      tries++;
      const output = result.exitCode === 0 ? text(result.stderr).trim() : describe(result);
      first ??= output;
      const report = () =>
        onStep?.({
          step: "prepare",
          ms: Date.now() - started,
          tries,
          exitCode: result.exitCode,
          tookCommands: lines.includes(READY),
          workdir: value(WORKDIR),
          about: value(ABOUT),
          output: output || undefined,
          // A box that is going away can fail in more than one way.
          firstOutput: first && first !== output ? first : undefined,
        });
      if (result.exitCode === 0) {
        report();
        return { workdir: value(WORKDIR) ?? workdir };
      }
      if (lines.includes(READY)) {
        report();
        const why = text(result.stderr).trim() || `exit code ${result.exitCode}`;
        return {
          error: `Could not prepare ${workdir} in ${id}: ${why}. The template image's user must be able to write there.`,
        };
      }
      if (signal?.aborted || Date.now() + wait > deadline) {
        report();
        return { error: `Sandbox ${id} did not become ready: ${describe(result)}` };
      }
      await delay(wait);
    }
  }

  /**
   * Cloud Run's way out drops packets that a sandbox takes to be fine, so its
   * downloads hang. Returns the library in the sandbox that prevents it. Without
   * one the sandbox still works, so a failure is reported and not thrown.
   */
  async function limitPackets(id: string, { signal, onStep }: SandboxSpec) {
    const started = Date.now();
    const path = `/tmp/${id}.so`;
    const report = (limited: boolean, output?: string) =>
      onStep?.({ step: "packets", ms: Date.now() - started, limited, output });
    const library = await readFile(options.packetLibrary ?? PACKET_LIBRARY).catch(() => undefined);
    if (!library) {
      report(false, "This service's image lacks the library that limits packet size.");
      return undefined;
    }
    const added = await inside(id, ["/bin/sh", "-c", ADD_LIBRARY, "af-packets", path], {
      signal,
      stdin: library,
      timeoutMs: 15000,
    });
    report(added.exitCode === 0, added.exitCode === 0 ? undefined : describe(added));
    return added.exitCode === 0 ? path : undefined;
  }

  function makeSandbox(id: string, workdir: string, library = ""): Sandbox {
    const resolvePath = (path: string): string => posix.resolve(workdir, path);
    let destroyed: Promise<void> | undefined;

    return {
      id,
      workdir,

      async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecResult> {
        const env = { ...sandboxEnv, ...execOptions.env };
        const args = ["exec", "--workdir=/"];
        for (const key of Object.keys(env)) {
          if (!ENV_NAME.test(key))
            throw new CloudRunSandboxError(`Invalid environment variable name "${key}".`);
          // Name only: the CLI reads the value from its own environment, not its argv.
          args.push("--env", key);
        }
        const token = randomUUID();
        const pidFile = `/tmp/af-exec-${token}.pid`;
        const statusFile = `/tmp/af-exec-${token}.status`;
        args.push(
          id,
          "--",
          "/bin/bash",
          "-c",
          EXEC_WRAPPER,
          "af-exec",
          pidFile,
          statusFile,
          resolvePath(execOptions.cwd ?? "."),
          command,
          ...(library ? [library] : []),
        );

        const result = await cli(args, {
          env,
          stdin: execOptions.stdin,
          onOutput: execOptions.onOutput,
          maxOutputBytes,
          signal: execOptions.signal,
          timeoutMs: execOptions.timeoutMs,
          onInterrupt: async () => {
            await inside(id, ["/bin/bash", "-c", KILL_TREE, "af-kill", pidFile], {
              timeoutMs: 15000,
            });
          },
        });
        let exitCode = result.exitCode;
        if (exitCode !== 0 && !result.timedOut && !result.aborted) {
          const status = await inside(
            id,
            ["/bin/sh", "-c", 'cat -- "$1" && rm -f -- "$1"', "af-status", statusFile],
            { timeoutMs: 15000 },
          );
          const code = text(status.stdout).trim();
          // No status: the command never ran to its end, or the sandbox is gone.
          exitCode = status.exitCode === 0 && /^\d+$/.test(code) ? Number(code) : CLI_FAILED;
        }
        return {
          exitCode,
          stdout: text(result.stdout),
          stderr: text(result.stderr),
          timedOut: result.timedOut,
        };
      },

      async readFile(path: string): Promise<Uint8Array> {
        const absolute = resolvePath(path);
        // Uncapped: callers enforce their own size limits on the bytes.
        const result = await inside(id, ["/bin/cat", "--", absolute]);
        if (result.exitCode !== 0) {
          throw new CloudRunSandboxError(
            `Cannot read ${absolute} in sandbox ${id}: ${describe(result)}`,
          );
        }
        return new Uint8Array(result.stdout);
      },

      async writeFile(path: string, data: string | Uint8Array): Promise<void> {
        const absolute = resolvePath(path);
        const result = await inside(
          id,
          ["/bin/sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "af-write", absolute],
          { stdin: data },
        );
        if (result.exitCode !== 0) {
          throw new CloudRunSandboxError(
            `Cannot write ${absolute} in sandbox ${id}: ${describe(result)}`,
          );
        }
      },

      destroy(): Promise<void> {
        destroyed ??= removeSandbox(id);
        return destroyed;
      },
    };
  }

  return {
    id: "cloud-run",
    // Images are fixed when the service is deployed. Without a template per
    // image, every sandbox runs the one template's.
    ignoresImages: templates.size === 0,
    offline: !options.egress,

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const id = `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const template = templates.get(spec.image ?? "") ?? options.template;
      const meta: Meta = { createdAt: Date.now(), labels: { ...spec.labels } };
      // Recorded first: the CLI cannot list sandboxes, so one that was started
      // and then forgotten could never be found again.
      await mkdir(options.root, { recursive: true });
      await writeFile(record(id), JSON.stringify(meta));

      // Without --workdir the CLI would use this process's own directory, which
      // the template lacks.
      const args = [
        "run",
        "--detach",
        "--stdin=false",
        `--template=${template}`,
        "--write",
        "--workdir=/",
        ...(options.egress ? ["--allow-egress"] : []),
        id,
        "--",
        ...IDLE,
      ];
      const fail = async (message: string): Promise<never> => {
        await removeSandbox(id).catch(() => undefined);
        throw new CloudRunSandboxError(message);
      };
      const begun = Date.now();
      const started = await cli(args, {
        signal: spec.signal,
        timeoutMs: 120000,
        maxOutputBytes: 64 * 1024,
        detaches: true,
      }).catch(async (error: unknown) => {
        await rm(record(id), { force: true });
        throw new CloudRunSandboxError(
          `The Cloud Run sandbox CLI did not start (${bin}). Deploy the service with the sandbox launcher.`,
          { cause: error },
        );
      });
      spec.onStep?.({
        step: "start",
        ms: Date.now() - begun,
        sandbox: id,
        template,
        exitCode: started.exitCode,
        timedOut: started.timedOut || undefined,
        output: text(started.stderr).trim() || text(started.stdout).trim() || undefined,
      });
      if (started.exitCode !== 0) {
        return fail(`sandbox run failed for template ${template}: ${describe(started)}`);
      }
      const prepared = await prepare(id, spec);
      if (prepared.error !== undefined) return fail(prepared.error);
      const library = options.egress ? await limitPackets(id, spec) : undefined;
      return makeSandbox(id, prepared.workdir, library);
    },

    async cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      const entries = await readdir(options.root).catch(() => [] as string[]);
      let removed = 0;
      for (const entry of entries) {
        if (!entry.startsWith(NAME_PREFIX) || !entry.endsWith(".json")) continue;
        const meta = await readMeta(join(options.root, entry));
        // A record without a usable timestamp cannot be proven young, so it is treated as old.
        const age = meta && meta.createdAt > 0 ? Date.now() - meta.createdAt : Infinity;
        const gone = await abandoned?.(meta?.labels ?? {}, age);
        if (!(gone ?? age >= olderThanMs)) continue;
        try {
          await removeSandbox(entry.slice(0, -".json".length));
          removed++;
        } catch {
          // Still there; the next sweep tries again.
        }
      }
      return removed;
    },
  };
}

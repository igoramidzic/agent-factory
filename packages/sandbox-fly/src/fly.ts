import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type {
  ExecOptions,
  ExecResult,
  Sandbox,
  SandboxAbandoned,
  SandboxProvider,
  SandboxSpec,
} from "@af/core";

export type FlySandboxOptions = {
  /** A Fly API token that may manage Machines in `app`. Sent only to `apiUrl`. */
  token: string;
  /** The Fly app that holds sandbox Machines. It should hold nothing else. */
  app: string;
  /** Host of the registry that holds built images. Default registry.fly.io. */
  registry?: string;
  /** Default image when SandboxSpec.image is not set. */
  image: string;
  /** Fly region code. Without it Fly picks the region nearest the caller. */
  region?: string;
  cpuKind?: "shared" | "performance";
  cpus?: number;
  memoryMb?: number;
  workdir?: string;
  apiUrl?: string;
  /** Per-stream cap on command output; the tail is kept. */
  maxOutputBytes?: number;
  /** How long one request waits for a running command before asking again. */
  pollMs?: number;
  /** How long a new Machine may take to start, image pull included. */
  startTimeoutMs?: number;
  /**
   * Stopped Machines to keep ready with the default image and size. Fly pulls a
   * Machine's image when it first starts, which takes most of a minute on a host
   * that has not seen it; starting a stopped Machine takes seconds. Default 0.
   */
  standby?: number;
  /** Test seams. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export class SandboxRuntimeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SandboxRuntimeError";
  }
}

const HELPER_SOURCE = readFileSync(new URL("./helper.sh", import.meta.url));
const HELPER_PATH = "/usr/local/lib/af-sandbox.sh";
const FACTORY_KEY = "agent_factory";
const CREATED_KEY = "agent_factory_created_at";
/** Marks a standby Machine; the value says which image and size it was made for. */
const STANDBY_KEY = "agent_factory_standby";
const LEASE_HEADER = "fly-machine-lease-nonce";
/** A standby still running after this long was left behind while being made. */
const STANDBY_STUCK_MS = 5 * 60_000;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MIN_PIECE_BYTES = 16 * 1024;
/** Waits in a row that Fly may cut off before the sandbox counts as unreachable. */
const MAX_CUT_OFF_POLLS = 3;
const MAX_ATTEMPTS = 6;
const NEW_MACHINE_GRACE_MS = 20_000;
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/** "3g", "512m" or a plain number of megabytes, rounded up to what Fly accepts. */
export function parseMemoryMb(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([gm])?b?$/i.exec(value.trim());
  if (!match) throw new Error(`Cannot read "${value}" as a memory size. Examples: 3g, 512m.`);
  const megabytes = Number(match[1]) * (match[2]?.toLowerCase() === "g" ? 1024 : 1);
  return Math.max(256, Math.ceil(megabytes / 256) * 256);
}

function base64(data: string | Uint8Array): string {
  return Buffer.from(data).toString("base64");
}

class FlyApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

interface ExecResponse {
  stdout?: string;
  stderr?: string;
  exit_code?: number;
}

interface MachineSummary {
  id: string;
  state?: string;
  config?: { metadata?: Record<string, string> };
}

interface JobReport {
  done: boolean;
  exitCode: number;
  stdoutBytes: number;
  stderrBytes: number;
  /** Present when the output was small enough to come back with the report. */
  inline?: { stdout: Buffer; stderr: Buffer };
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

export function createFlySandboxProvider(options: FlySandboxOptions): SandboxProvider {
  const doFetch = options.fetch ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const apiUrl = (options.apiUrl ?? "https://api.machines.dev").replace(/\/+$/, "");
  const machinesUrl = `${apiUrl}/v1/apps/${encodeURIComponent(options.app)}/machines`;
  const workdir = posix.resolve("/", options.workdir ?? "/workspace");
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
  const pollMs = options.pollMs ?? 45_000;
  const startTimeoutMs = options.startTimeoutMs ?? 5 * 60_000;
  // Fly does not document its request and response size limits, only that it answers
  // 413 beyond them. These start at a size that works and shrink when it says so.
  let readPieceBytes = 512 * 1024;
  let writePieceBytes = 256 * 1024;

  /**
   * One API call. Requests Fly refused before acting on them (429) and transient
   * failures are retried; every helper command is safe to repeat.
   */
  function imageRef(key: string): { host: string; tag: string; ref: string } {
    const host = options.registry ?? "registry.fly.io";
    const tag = `env-${key.replace(/[^A-Za-z0-9_.-]/g, "-")}`;
    return { host, tag, ref: `${host}/${options.app}:${tag}` };
  }

  async function api<T>(
    method: string,
    url: string,
    body?: unknown,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await doFetch(url, {
          method,
          headers: {
            authorization: `Bearer ${options.token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (signal?.aborted || isAbort(error)) throw error;
        if (attempt >= MAX_ATTEMPTS) {
          throw new SandboxRuntimeError(`Fly API request failed: ${method} ${url}`, {
            cause: error,
          });
        }
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      const text = await response.text();
      if (response.ok) return (text ? JSON.parse(text) : {}) as T;

      let detail: { error?: string; status?: string } = {};
      try {
        detail = JSON.parse(text) as typeof detail;
      } catch {
        // Not JSON: the raw text is the message.
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < MAX_ATTEMPTS) {
        const retryAfter = Number(response.headers.get("retry-after"));
        await sleep(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 500 * 2 ** (attempt - 1),
        );
        continue;
      }
      throw new FlyApiError(
        response.status,
        detail.status,
        detail.error ?? (text.trim() || `HTTP ${response.status}`),
      );
    }
  }

  function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async function destroyMachine(id: string): Promise<void> {
    try {
      await api("DELETE", `${machinesUrl}/${id}?force=true`);
    } catch (error) {
      if (error instanceof FlyApiError && error.httpStatus === 404) return;
      throw new SandboxRuntimeError(`Could not destroy sandbox ${id}: ${describe(error)}`, {
        cause: error,
      });
    }
  }

  function makeSandbox(machineId: string): Sandbox {
    const resolvePath = (path: string): string => posix.resolve(workdir, path);
    const execUrl = `${machinesUrl}/${machineId}/exec`;
    /** Finished jobs whose files the next start removes, saving a request each. */
    let finished: string[] = [];
    let destroyed: Promise<void> | undefined;

    /** Runs the helper inside the Machine. Rejects unless it exits 0. */
    async function helper(
      args: (string | number)[],
      input: { stdin?: string; signal?: AbortSignal; waitMs?: number } = {},
    ): Promise<string> {
      let response: ExecResponse;
      try {
        response = await api<ExecResponse>(
          "POST",
          execUrl,
          {
            command: ["/bin/bash", HELPER_PATH, ...args.map(String)],
            ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
            // The helper returns by itself after `waitMs`; this is only the backstop.
            timeout: Math.min(600, Math.ceil((input.waitMs ?? 0) / 1000) + 60),
          },
          input.signal,
        );
      } catch (error) {
        if (error instanceof FlyApiError && error.httpStatus !== 413) {
          throw new SandboxRuntimeError(
            `Sandbox ${machineId} did not run "${String(args[0])}": ${error.message}`,
            { cause: error },
          );
        }
        throw error;
      }
      if (response.exit_code !== 0) {
        throw new SandboxRuntimeError(
          (response.stderr ?? "").trim() ||
            `helper "${String(args[0])}" exited with ${response.exit_code}`,
        );
      }
      return response.stdout ?? "";
    }

    function isTooLarge(error: unknown): boolean {
      return error instanceof FlyApiError && error.httpStatus === 413;
    }

    /** Fly gave up on the exec request (408); `helper` wraps it. */
    function isCutOff(error: unknown): boolean {
      const cause = error instanceof SandboxRuntimeError ? error.cause : error;
      return cause instanceof FlyApiError && cause.httpStatus === 408;
    }

    function parseReport(output: string): JobReport {
      const lines = output.split("\n");
      const head = (lines[0] ?? "").split(" ");
      if (head[0] === "running")
        return { done: false, exitCode: 0, stdoutBytes: 0, stderrBytes: 0 };
      if (head[0] === "missing") {
        throw new SandboxRuntimeError(
          `The command did not start in sandbox ${machineId}: Fly cut off the request that starts it.`,
        );
      }
      if (head[0] !== "exit" || head.length !== 4) {
        throw new SandboxRuntimeError(
          `Unexpected reply from sandbox ${machineId}: ${output.slice(0, 200)}`,
        );
      }
      const report: JobReport = {
        done: true,
        exitCode: Number(head[1]),
        stdoutBytes: Number(head[2]),
        stderrBytes: Number(head[3]),
      };
      if (lines.length >= 3) {
        report.inline = {
          stdout: Buffer.from(lines[1] ?? "", "base64"),
          stderr: Buffer.from(lines[2] ?? "", "base64"),
        };
      }
      return report;
    }

    /** Asks for the job's state, waiting up to `waitMs` for it to finish. */
    async function poll(jobId: string, waitMs: number, signal?: AbortSignal): Promise<JobReport> {
      let cutOff = 0;
      for (;;) {
        try {
          const tenths = Math.max(1, Math.ceil(waitMs / 100));
          return parseReport(
            await helper(["wait", jobId, tenths, Math.floor(readPieceBytes / 2)], {
              signal,
              waitMs,
            }),
          );
        } catch (error) {
          // Fly drops an exec request that runs past about 65 s with a 408. Waiting
          // changes nothing in the sandbox and the job runs on, so just ask again.
          if (isCutOff(error) && cutOff < MAX_CUT_OFF_POLLS && !signal?.aborted) {
            cutOff++;
            continue;
          }
          if (!isTooLarge(error) || readPieceBytes <= MIN_PIECE_BYTES) throw error;
          readPieceBytes = Math.floor(readPieceBytes / 2);
        }
      }
    }

    /** The last `maxOutputBytes` of one of a finished job's output streams. */
    async function readStream(jobId: string, stream: "out" | "err", size: number): Promise<Buffer> {
      const chunks: Buffer[] = [];
      let offset = Math.max(0, size - maxOutputBytes);
      while (offset < size) {
        try {
          const length = Math.min(readPieceBytes, size - offset);
          const piece = Buffer.from(
            await helper(["read", jobId, stream, offset, length]),
            "base64",
          );
          if (piece.length === 0) break;
          chunks.push(piece);
          offset += piece.length;
        } catch (error) {
          if (!isTooLarge(error) || readPieceBytes <= MIN_PIECE_BYTES) throw error;
          readPieceBytes = Math.floor(readPieceBytes / 2);
        }
      }
      return Buffer.concat(chunks);
    }

    return {
      id: machineId,
      workdir,

      async exec(command: string, execOptions: ExecOptions = {}): Promise<ExecResult> {
        const env = execOptions.env ?? {};
        for (const key of Object.keys(env)) {
          if (!ENV_NAME.test(key))
            throw new SandboxRuntimeError(`Invalid environment variable name "${key}".`);
        }
        const signal = execOptions.signal;
        if (signal?.aborted) return { exitCode: 130, stdout: "", stderr: "", timedOut: false };

        const jobId = randomUUID();
        const deadline =
          execOptions.timeoutMs === undefined
            ? Number.POSITIVE_INFINITY
            : Date.now() + execOptions.timeoutMs;
        const window = (): number => Math.max(100, Math.min(pollMs, deadline - Date.now()));
        // The job description travels on stdin: Fly's exec has no per-command
        // environment, and argv would show the values to every process in the sandbox.
        const description =
          [
            base64(command),
            base64(resolvePath(execOptions.cwd ?? ".")),
            execOptions.stdin === undefined ? "-" : base64(execOptions.stdin),
            ...Object.entries(env).map(([key, value]) => `${key} ${base64(value)}`),
          ].join("\n") + "\n";

        let timedOut = false;
        let aborted = false;
        let report: JobReport | undefined;
        try {
          const purge = finished;
          const waitMs = window();
          let output: string;
          try {
            output = await helper(
              [
                "start",
                jobId,
                Math.ceil(waitMs / 100),
                Math.floor(readPieceBytes / 2),
                purge.length > 0 ? purge.join(",") : "-",
              ],
              { stdin: description, signal, waitMs },
            );
          } catch (error) {
            // The reply was too big to return, or Fly cut the request off while the
            // helper waited (408): the job runs on either way, and the next poll
            // says if it never started.
            if (!isTooLarge(error) && !isCutOff(error)) throw error;
            output = "running";
          }
          finished = finished.filter((id) => !purge.includes(id));
          report = parseReport(output);
          while (!report.done) {
            if (signal?.aborted) {
              aborted = true;
              break;
            }
            if (Date.now() >= deadline) {
              timedOut = true;
              break;
            }
            report = await poll(jobId, window(), signal);
          }
        } catch (error) {
          if (!signal?.aborted) throw error;
          aborted = true;
        }

        if (timedOut || aborted) {
          // Stop the whole process tree, then collect what the command printed.
          await helper(["kill", jobId]);
          report = await poll(jobId, 3000);
        }
        if (!report?.done) {
          finished.push(jobId);
          return {
            exitCode: timedOut ? 124 : 130,
            stdout: "",
            stderr: `The command could not be stopped in sandbox ${machineId}.`,
            timedOut,
          };
        }
        // Only once its output is read may a later start purge the job: commands can
        // run side by side (a sampler beside a long command), and one that starts
        // while this output is read in pieces must not delete it.
        let stdout: Buffer;
        let stderr: Buffer;
        try {
          stdout = report.inline?.stdout ?? (await readStream(jobId, "out", report.stdoutBytes));
          stderr = report.inline?.stderr ?? (await readStream(jobId, "err", report.stderrBytes));
        } finally {
          finished.push(jobId);
        }
        return {
          exitCode: timedOut ? 124 : aborted ? 130 : report.exitCode,
          stdout: stdout.subarray(Math.max(0, stdout.length - maxOutputBytes)).toString("utf8"),
          stderr: stderr.subarray(Math.max(0, stderr.length - maxOutputBytes)).toString("utf8"),
          timedOut,
        };
      },

      async readFile(path: string): Promise<Uint8Array> {
        const absolute = resolvePath(path);
        const chunks: Buffer[] = [];
        let offset = 0;
        let size = Number.POSITIVE_INFINITY;
        while (offset < size) {
          let output: string;
          try {
            output = await helper(["get", absolute, offset, readPieceBytes]);
          } catch (error) {
            if (isTooLarge(error) && readPieceBytes > MIN_PIECE_BYTES) {
              readPieceBytes = Math.floor(readPieceBytes / 2);
              continue;
            }
            throw new SandboxRuntimeError(
              `Cannot read ${absolute} in sandbox ${machineId}: ${describe(error)}`,
              { cause: error },
            );
          }
          const [head = "", data = ""] = output.split("\n");
          size = Number(head.replace(/^size /, ""));
          const piece = Buffer.from(data, "base64");
          if (!Number.isFinite(size) || (piece.length === 0 && offset < size)) {
            throw new SandboxRuntimeError(
              `Cannot read ${absolute} in sandbox ${machineId}: unexpected reply.`,
            );
          }
          chunks.push(piece);
          offset += piece.length;
        }
        return new Uint8Array(Buffer.concat(chunks));
      },

      async writeFile(path: string, data: string | Uint8Array): Promise<void> {
        const absolute = resolvePath(path);
        const bytes = Buffer.from(data);
        let offset = 0;
        do {
          const piece = bytes.subarray(offset, offset + writePieceBytes);
          try {
            await helper(["put", absolute, offset], { stdin: piece.toString("base64") });
          } catch (error) {
            if (isTooLarge(error) && writePieceBytes > MIN_PIECE_BYTES) {
              writePieceBytes = Math.floor(writePieceBytes / 2);
              continue;
            }
            throw new SandboxRuntimeError(
              `Cannot write ${absolute} in sandbox ${machineId}: ${describe(error)}`,
              { cause: error },
            );
          }
          offset += piece.length;
        } while (offset < bytes.length);
      },

      destroy(): Promise<void> {
        destroyed ??= destroyMachine(machineId);
        return destroyed;
      },
    };
  }

  async function waitUntilStarted(machineId: string): Promise<void> {
    const started = Date.now();
    const deadline = started + startTimeoutMs;
    for (;;) {
      try {
        await api("GET", `${machinesUrl}/${machineId}/wait?state=started&timeout=60`);
        return;
      } catch (error) {
        // 408: not started within this request's window. 404: while a Machine is
        // being placed and its image pulled, the wait endpoint does not know it yet,
        // though the Machine exists. Only a Machine that is really gone is final.
        const status = error instanceof FlyApiError ? error.httpStatus : 0;
        if ((status !== 408 && status !== 404) || Date.now() >= deadline) throw error;
        if (status === 404) {
          const exists = await api("GET", `${machinesUrl}/${machineId}`).then(
            () => true,
            (lookup: unknown) => {
              if (lookup instanceof FlyApiError && lookup.httpStatus === 404) return false;
              throw lookup;
            },
          );
          if (!exists && Date.now() - started >= NEW_MACHINE_GRACE_MS) throw error;
          await sleep(2000);
        }
      }
    }
  }

  const standbyCount = options.standby ?? 0;
  const guest = {
    cpu_kind: options.cpuKind ?? "shared",
    cpus: options.cpus ?? 2,
    memory_mb: options.memoryMb ?? 2048,
  };
  const standbySpec = [options.image, guest.cpu_kind, guest.cpus, guest.memory_mb].join("|");

  function machineConfig(image: string, metadata: Record<string, string>, autoDestroy: boolean) {
    return {
      image,
      // Deliberately no env, no services and no volumes: nothing from the worker
      // reaches the sandbox except the commands it is asked to run.
      init: { exec: ["sleep", "infinity"] },
      guest,
      restart: { policy: "no" },
      auto_destroy: autoDestroy,
      metadata,
      files: [
        { guest_path: HELPER_PATH, raw_value: HELPER_SOURCE.toString("base64"), mode: 0o755 },
      ],
    };
  }

  function machineName(): string {
    return `af-sbx-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  }

  /** Wait for the Machine and make its workdir; a Machine that cannot be used is destroyed. */
  async function ready(machineId: string): Promise<Sandbox> {
    const sandbox = makeSandbox(machineId);
    try {
      await waitUntilStarted(machineId);
      await api("POST", `${machinesUrl}/${machineId}/exec`, {
        command: ["/bin/bash", HELPER_PATH, "prepare", workdir],
        timeout: 60,
      }).then((result) => {
        const { exit_code, stderr } = result as ExecResponse;
        if (exit_code !== 0) throw new Error((stderr ?? "").trim() || `exit code ${exit_code}`);
      });
    } catch (error) {
      await sandbox.destroy().catch(() => undefined);
      throw new SandboxRuntimeError(`Could not prepare sandbox ${machineId}: ${describe(error)}`, {
        cause: error,
      });
    }
    return sandbox;
  }

  // Standby Machines carry STANDBY_KEY and not FACTORY_KEY, so `cleanup` leaves
  // them alone. Taking one rewrites its metadata to that of an ordinary sandbox,
  // under a Fly lease so that two workers cannot take the same one. A Machine's
  // root filesystem is new on every start, and a standby has never run a command.
  async function listStandby(): Promise<MachineSummary[]> {
    const machines = await api<MachineSummary[]>("GET", machinesUrl);
    return machines.filter((machine) => machine.config?.metadata?.[STANDBY_KEY] !== undefined);
  }

  /** Start a stopped standby as a sandbox with `metadata`. Null when there is none to take. */
  async function takeStandby(metadata: Record<string, string>): Promise<string | null> {
    if (standbyCount === 0) return null;
    let machines: MachineSummary[];
    try {
      machines = await listStandby();
    } catch {
      return null;
    }
    for (const machine of machines) {
      if (machine.state !== "stopped") continue;
      if (machine.config?.metadata?.[STANDBY_KEY] !== standbySpec) continue;
      const url = `${machinesUrl}/${machine.id}`;
      let lease: Record<string, string> | undefined;
      try {
        const granted = await api<{ data?: { nonce?: string } }>("POST", `${url}/lease`, {
          ttl: 60,
        });
        if (!granted.data?.nonce) continue;
        lease = { [LEASE_HEADER]: granted.data.nonce };
        await api(
          "POST",
          url,
          { config: machineConfig(options.image, metadata, true), skip_launch: true },
          undefined,
          lease,
        );
        // Fly refuses to start a Machine for a moment after its config changed.
        for (let attempt = 1; ; attempt++) {
          try {
            await api("POST", `${url}/start`, undefined, undefined, lease);
            break;
          } catch (error) {
            const replacing = error instanceof FlyApiError && error.httpStatus === 412;
            if (!replacing || attempt >= 40) throw error;
            await sleep(250);
          }
        }
        await api("DELETE", `${url}/lease`, undefined, undefined, lease).catch(() => undefined);
        return machine.id;
      } catch {
        // Another worker holds it, or it would not start: try the next one. Once its
        // metadata is rewritten it is an ordinary sandbox, which `cleanup` removes.
        if (lease) {
          await api("DELETE", `${url}/lease`, undefined, undefined, lease).catch(() => undefined);
        }
      }
    }
    return null;
  }

  let replenishing: Promise<void> | undefined;
  /** Bring the standby Machines to the configured number, image and size. */
  function replenish(): Promise<void> {
    replenishing ??= (async () => {
      const machines = await listStandby();
      let kept = 0;
      for (const machine of machines) {
        const metadata = machine.config?.metadata ?? {};
        if (metadata[STANDBY_KEY] !== standbySpec || kept >= standbyCount) {
          await destroyMachine(machine.id).catch(() => undefined);
          continue;
        }
        kept++;
        const age = Date.now() - Number(metadata[CREATED_KEY]);
        if (machine.state === "started" && !(age < STANDBY_STUCK_MS)) {
          await api("POST", `${machinesUrl}/${machine.id}/stop`).catch(() => undefined);
        }
      }
      for (; kept < standbyCount; kept++) {
        const machine = await api<{ id: string }>("POST", machinesUrl, {
          name: machineName(),
          ...(options.region ? { region: options.region } : {}),
          config: machineConfig(
            options.image,
            { [STANDBY_KEY]: standbySpec, [CREATED_KEY]: String(Date.now()) },
            false,
          ),
        });
        try {
          // Its first start is what puts the image on the host.
          await waitUntilStarted(machine.id);
          await api("POST", `${machinesUrl}/${machine.id}/stop`);
        } catch (error) {
          await destroyMachine(machine.id).catch(() => undefined);
          throw error;
        }
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        replenishing = undefined;
      });
    return replenishing;
  }

  return {
    id: "fly",

    // Images built from a repository's Dockerfile live in the sandbox app's own
    // repository in Fly's registry, which its Machines can pull without credentials.
    images: {
      async find(key: string): Promise<string | null> {
        const { host, tag, ref } = imageRef(key);
        const response = await doFetch(`https://${host}/v2/${options.app}/manifests/${tag}`, {
          method: "HEAD",
          headers: {
            authorization: `Basic ${Buffer.from(`x:${options.token}`).toString("base64")}`,
            accept: MANIFEST_TYPES,
          },
        });
        if (response.status === 200) return ref;
        if (response.status === 404) return null;
        throw new SandboxRuntimeError(
          `Fly registry answered ${response.status} looking for ${ref}`,
        );
      },
      pushTarget(key: string) {
        const { host, ref } = imageRef(key);
        return Promise.resolve({ ref, registry: host, username: "x", password: options.token });
      },
    },

    async create(spec: SandboxSpec): Promise<Sandbox> {
      const metadata: Record<string, string> = {};
      for (const [key, value] of Object.entries(spec.labels ?? {})) {
        if (key !== "" && key !== FACTORY_KEY && key !== CREATED_KEY) metadata[key] = value;
      }
      metadata[FACTORY_KEY] = "1";
      metadata[CREATED_KEY] = String(Date.now());

      const image = spec.image ?? options.image;
      if (image === options.image) {
        const taken = await takeStandby(metadata);
        if (taken) {
          void replenish();
          try {
            return await ready(taken);
          } catch {
            // A standby that will not start is no reason to fail: make a new Machine.
          }
        }
      }

      let machine: { id: string };
      try {
        machine = await api<{ id: string }>("POST", machinesUrl, {
          name: machineName(),
          ...(options.region ? { region: options.region } : {}),
          config: machineConfig(image, metadata, true),
        });
      } catch (error) {
        throw new SandboxRuntimeError(`Fly could not create a sandbox: ${describe(error)}`, {
          cause: error,
        });
      }
      return ready(machine.id);
    },

    async cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number> {
      // The sweep is also what keeps the standby Machines in place; it does not wait.
      void replenish();
      let machines: MachineSummary[];
      try {
        machines = await api<MachineSummary[]>("GET", `${machinesUrl}?metadata.${FACTORY_KEY}=1`);
      } catch (error) {
        throw new SandboxRuntimeError(`Could not list Fly sandboxes: ${describe(error)}`, {
          cause: error,
        });
      }
      let removed = 0;
      for (const machine of machines) {
        // The filter is repeated here so that a server that ignored it cannot make
        // this delete Machines the factory did not create.
        if (machine.config?.metadata?.[FACTORY_KEY] !== "1") continue;
        const createdAt = Number(machine.config.metadata[CREATED_KEY]);
        // A sandbox without a usable timestamp cannot be proven young, so it is treated as old.
        const age =
          Number.isFinite(createdAt) && createdAt > 0
            ? Date.now() - createdAt
            : Number.POSITIVE_INFINITY;
        if (age < olderThanMs) {
          if (!abandoned) continue;
          const labels: Record<string, string> = {};
          for (const [key, value] of Object.entries(machine.config.metadata)) {
            if (key !== FACTORY_KEY && key !== CREATED_KEY) labels[key] = value;
          }
          if (!(await abandoned(labels, age))) continue;
        }
        try {
          await destroyMachine(machine.id);
          removed++;
        } catch {
          // Left for the next sweep.
        }
      }
      return removed;
    },
  };
}

import { spawn as nodeSpawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";

/** The slice of ChildProcess we use; lets tests substitute a scripted fake. */
export interface ChildLike extends EventEmitter {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => ChildLike;

/** Argument arrays only: nothing here ever goes through a host shell. */
export const defaultSpawn: SpawnFn = (command, args, env) =>
  nodeSpawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"] });

/** Keeps the last `limit` bytes written to it. */
export class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.limit) {
      const first = this.chunks[0];
      if (!first) break;
      const excess = this.size - this.limit;
      if (first.length <= excess) {
        this.chunks.shift();
        this.size -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

export interface RunOptions {
  onOutput?: (stream: "stdout" | "stderr", chunk: Uint8Array) => void;
  env?: Record<string, string>;
  stdin?: string | Uint8Array;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  /** Called once if the process is being cut short (timeout or abort), before it is killed. */
  onInterrupt?: () => Promise<void>;
  timeoutMs?: number;
  /**
   * The command starts something that outlives it and may keep its output open.
   * Settle soon after the command itself exits.
   */
  detaches?: boolean;
}

export interface RunResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  timedOut: boolean;
  aborted: boolean;
}

/** Grace for the in-container kill to take effect before the local client is killed. */
const KILL_GRACE_MS = 3000;
/** Time for the last output of a command that has exited to arrive. */
const DRAIN_MS = 250;

/** Rejects when the command cannot start. A non-zero exit is a result. */
export function run(
  spawn: SpawnFn,
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const cap = options.maxOutputBytes ?? Number.POSITIVE_INFINITY;
  const timeout = options.timeoutMs;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({
        exitCode: 130,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        timedOut: false,
        aborted: true,
      });
      return;
    }
    const child = spawn(command, args, { ...process.env, ...options.env });
    const out = new TailBuffer(cap);
    const err = new TailBuffer(cap);
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode: timedOut ? 124 : aborted ? 130 : (code ?? 1),
        stdout: out.toBuffer(),
        stderr: err.toBuffer(),
        timedOut,
        aborted,
      });
    };
    const interrupt = (): void => {
      // Killing the local client alone would leave the command running in the container,
      // so the caller's hook kills the in-container tree first.
      const hook = options.onInterrupt
        ? options.onInterrupt().catch(() => undefined)
        : Promise.resolve();
      void hook.then(() => {
        if (settled) return;
        graceTimer = setTimeout(() => {
          child.kill("SIGKILL");
          // If the client ignores the kill, stop waiting for it.
          setTimeout(() => finish(null), 1000).unref();
        }, KILL_GRACE_MS);
        graceTimer.unref();
      });
    };
    function onAbort(): void {
      if (settled || timedOut || aborted) return;
      aborted = true;
      interrupt();
    }

    child.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Failed to start "${command}": ${error.message}`, { cause: error }));
    });
    child.on("close", (code: number | null) => finish(code));
    if (options.detaches) {
      child.on("exit", (code: number | null) => {
        setTimeout(() => {
          finish(code);
          // Keep reading, so what is still running never writes to a closed pipe.
          for (const stream of [child.stdout, child.stderr])
            (stream as { unref?: () => void } | null)?.unref?.();
        }, DRAIN_MS).unref();
      });
    }

    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        if (settled || aborted) return;
        timedOut = true;
        interrupt();
      }, timeout);
    }

    for (const stream of ["stdout", "stderr"] as const) {
      child[stream]?.on("data", (chunk: Buffer) => {
        (stream === "stdout" ? out : err).push(chunk);
        options.onOutput?.(stream, chunk);
      });
    }

    const stdin = child.stdin;
    // EPIPE is expected when the command exits without reading its input.
    stdin?.on("error", () => undefined);
    if (options.stdin === undefined) stdin?.end();
    else stdin?.end(options.stdin);
  });
}

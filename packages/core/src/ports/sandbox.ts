/**
 * Sandbox port: an isolated, ephemeral machine where untrusted, model-directed
 * commands run. Five operations are enough for every provider surveyed in
 * docs/research.md (OCI containers, E2B, GKE Agent Sandbox, Cloud Run sandboxes).
 * Every adapter runs the shared contract tests in `@af/core/testing/sandbox-contract`.
 */

export interface ExecOptions {
  cwd?: string;
  /** Visible to this one command only. Never persisted in the sandbox. */
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
  /**
   * Called with output as the command produces it, for commands worth watching
   * live (an agent CLI's event stream). The result still carries all of it.
   */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface Sandbox {
  readonly id: string;
  /** Absolute path inside the sandbox where the repository is checked out. */
  readonly workdir: string;
  /** Runs `command` through `bash -lc`. Never throws on a non-zero exit. */
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  /** Paths are absolute, or relative to `workdir`. */
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  /** Idempotent. */
  destroy(): Promise<void>;
}

export interface SandboxSpec {
  image?: string;
  /** Free-form labels for tracing a sandbox back to its task. */
  labels?: Record<string, string>;
}

/** Where a provider keeps images built for repositories that bring their own Dockerfile. */
export interface SandboxImageStore {
  /** The reference of the image stored under `key`, or null when there is none yet. */
  find(key: string): Promise<string | null>;
  /** Where to push the image for `key`, with credentials that may push there. */
  pushTarget(
    key: string,
  ): Promise<{ ref: string; registry: string; username: string; password: string }>;
}

/**
 * Told a sandbox's labels (as given at create) and age, says whether whoever
 * created it is gone. Asked only after the sandbox was listed, so an owner that
 * still holds its task when asked was holding it when the sandbox was made.
 */
export type SandboxAbandoned = (
  labels: Readonly<Record<string, string>>,
  ageMs: number,
) => boolean | Promise<boolean>;

/** A sandbox as the provider sees it from outside: for a person looking at what is running. */
export interface SandboxInfo {
  id: string;
  image: string;
  /** The labels given at create, e.g. the task it serves. */
  labels: Record<string, string>;
  /** The provider's word for its state: `running`, `exited`, ... */
  status: string;
  createdAt: Date | null;
  /** Null when the provider could not say (the sandbox is not running, say). */
  cpuPercent: number | null;
  memUsedMb: number | null;
  memLimitMb: number | null;
}

export interface SandboxProvider {
  readonly id: string;
  /** Absent when the provider cannot run images built at run time. */
  readonly images?: SandboxImageStore;
  create(spec: SandboxSpec): Promise<Sandbox>;
  /**
   * Removes sandboxes created at least `olderThanMs` ago, which a crashed worker
   * left behind, and younger ones that `abandoned` says nobody is using any more.
   * Returns how many were removed.
   */
  cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number>;
  /** Every sandbox this provider made that still exists, newest first. */
  list?(): Promise<SandboxInfo[]>;
  /** Removes one sandbox by id, whatever it is doing. False when there is none. */
  remove?(id: string): Promise<boolean>;
}

/**
 * Sandbox port: an isolated, ephemeral machine where untrusted, model-directed
 * commands run. Optional capabilities depend on the sandbox provider.
 * Every adapter runs the shared contract tests in `@af/core/testing/sandbox-contract`.
 */

import type { Writable } from "node:stream";

export interface ExecOptions {
  onOutput?: (stream: "stdout" | "stderr", chunk: Uint8Array) => void;
  cwd?: string;
  /** Visible to this one command only. Never persisted in the sandbox. */
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string | Uint8Array;
  /** Private preparation only. The caller drives and closes the input stream. */
  exchange?: (stdin: Writable) => void;
  signal?: AbortSignal;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The kernel recorded a memory kill in this disposable command container. */
  oomKilled?: true;
}

export type TestService = "postgres" | "redis";

export interface Sandbox {
  readonly id: string;
  /** Absolute path inside the sandbox where the repository is checked out. */
  readonly workdir: string;
  /** Runs `command` through `bash -lc`. Never throws on a non-zero exit. */
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  /** Paths are absolute, or relative to `workdir`. */
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  /** Start isolated loopback services. This box owns their lifetime and data. */
  startServices?(
    services: readonly TestService[],
    signal: AbortSignal,
  ): Promise<Record<string, string>>;
  /** Stop command groups before retaining a process workspace between turns. */
  quiesce?(): void;
  /** Freeze a private setup volume before copying it into disposable commands. */
  freeze?(): Promise<void>;
  /** Transfer only a validated, frozen preparation to the provider's scoped cache. */
  retainPrepared?(key: string): Promise<boolean>;
  /** Idempotent. */
  destroy(): Promise<void>;
}

/** The label that names the task a sandbox serves. The pipeline sets it on every one. */
export const TASK_LABEL = "agent-factory.task";
/** Ephemeral private volumes must never appear as manageable admin orphans. */
export const PRIVATE_LABEL = "agent-factory.private";

export interface SandboxSpec {
  signal?: AbortSignal;
  privateWorkspace?: "prepare" | { seed: string };
  image?: string;
  /** Free-form labels for tracing a sandbox back to its task. */
  labels?: Record<string, string>;
}

/**
 * Told a sandbox's labels (as given at create) and age, says whether whoever
 * created it is gone. Asked only after the sandbox was listed, so an owner that
 * still holds its task when asked was holding it when the sandbox was made.
 * Undefined when the labels do not tell; the sandbox's age then decides.
 */
export type SandboxAbandoned = (
  labels: Readonly<Record<string, string>>,
  ageMs: number,
) => boolean | undefined | Promise<boolean | undefined>;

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

export const PACKAGE_ORIGIN = "http://127.0.0.1:4873";
export interface PackageDownload {
  family: "npm" | "python" | "dotnet";
  /** A fixed fetch command in a scratch directory, never a repository script. */
  command: string;
  /** Cache locations for the subsequent offline install. */
  env: Record<string, string>;
}
export interface PackageRegistry {
  key: string;
  prepare(
    box: Sandbox,
    download: PackageDownload,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<"ready" | "failed" | "timeout">;
}

/** A worker-local policy for authenticated, immutable pnpm cache bundles.
 * Only the fingerprint travels beyond the runner. The box gets verified bytes. */
export interface PnpmBundle {
  key: string;
  timeoutMs: number;
  prepare(box: Sandbox, timeoutMs: number): Promise<"ready" | "failed" | "timeout">;
}
export type PnpmMirror = (repoId: string, signal: AbortSignal) => Promise<PnpmBundle | undefined>;

/** Private commands require a provider with enforced offline, disposable copies. */
export function privateIsolation(provider: SandboxProvider) {
  return provider.id === "docker" || provider.id === "cloud-run";
}

export interface SandboxProvider {
  readonly id: string;
  /** True when `image` in a spec means nothing here: every sandbox is the worker's own machine. */
  readonly ignoresImages?: boolean;
  create(spec: SandboxSpec): Promise<Sandbox>;
  /** Acquire a read-only preparation, never a running command or its changes. */
  restorePrepared?(key: string, image: string, signal?: AbortSignal): Promise<Sandbox | undefined>;
  /**
   * Removes sandboxes that `abandoned` says nobody is using any more, and those
   * it knows nothing about once they were created at least `olderThanMs` ago. One
   * still in use stays, however old: a long task is not a crashed one.
   * Returns how many were removed.
   */
  cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number>;
  /** Every sandbox this provider made that still exists, newest first. */
  list?(): Promise<SandboxInfo[]>;
  /** Removes one sandbox by id, whatever it is doing. False when there is none. */
  remove?(id: string): Promise<boolean>;
}

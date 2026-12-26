/**
 * Sandbox port: an isolated, ephemeral machine where untrusted, model-directed
 * commands run. Optional capabilities depend on the sandbox provider.
 * Every adapter runs the shared contract tests in `@af/core/testing/sandbox-contract`.
 */

export interface ExecOptions {
  onOutput?: (stream: "stdout" | "stderr", chunk: Uint8Array) => void;
  cwd?: string;
  /** Visible to this one command only. Never persisted in the sandbox. */
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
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
  /** Stop command groups before retaining a process workspace between turns. */
  quiesce?(): void;
  /** Idempotent. */
  destroy(): Promise<void>;
}

/** The label that names the task a sandbox serves. The pipeline sets it on every one. */
export const TASK_LABEL = "agent-factory.task";
/**
 * Marks a chat's workspace. The service that made it keeps it between commands
 * and removes it itself, so no task lease says whether it is still in use.
 */
export const CHAT_LABEL = "agent-factory.chat";

/**
 * For commands in a sandbox without a network. Package managers take a missing
 * network for a passing fault and retry for minutes, some for longer than any
 * limit here. Told so, they use what is on disk and otherwise fail at once.
 * Go and Corepack already do.
 */
export const OFFLINE_ENV: Readonly<Record<string, string>> = {
  npm_config_offline: "true",
  pnpm_config_offline: "true",
  YARN_ENABLE_NETWORK: "false",
  PIP_RETRIES: "0",
  UV_OFFLINE: "1",
  CARGO_NET_OFFLINE: "true",
  NUGET_ENHANCED_MAX_NETWORK_TRY_COUNT: "1",
};

/** What one step of starting a sandbox did, for the operator's log. No secrets. */
export type SandboxStep = { step: string; ms: number } & Record<
  string,
  string | number | boolean | undefined
>;

export interface SandboxSpec {
  /** Told about each step of the start, the failed one included. */
  onStep?: (step: SandboxStep) => void;
  signal?: AbortSignal;
  /**
   * Give the sandbox a home and temp directory of its own. Containers always
   * have one. A provider that runs on the host would otherwise share the host's.
   */
  ownHome?: boolean;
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

export interface SandboxProvider {
  readonly id: string;
  /** True when its sandboxes are started without any network. */
  readonly offline?: boolean;
  create(spec: SandboxSpec): Promise<Sandbox>;
  /**
   * Removes sandboxes that `abandoned` says nobody is using any more, and those
   * it knows nothing about once they were created at least `olderThanMs` ago. One
   * still in use stays, however old: a long task is not a crashed one.
   * Returns how many were removed.
   */
  cleanup(olderThanMs: number, abandoned?: SandboxAbandoned): Promise<number>;
}

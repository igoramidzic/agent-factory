import { spawn } from "node:child_process";

const GIT_TIMEOUT_MS = 15 * 60_000;

interface GitResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
}

export function runGit(
  binary: string,
  args: readonly string[],
  options: {
    cwd?: string;
    signal?: AbortSignal;
    limit?: number;
    env?: Record<string, string>;
    stdin?: string | Uint8Array;
  } = {},
): Promise<GitResult> {
  return new Promise((done, reject) => {
    const child = spawn(binary, [...args], {
      signal: options.signal,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      // Never wait on a prompt nobody can see: a missing credential is an error.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (options.limit && size > options.limit) child.kill("SIGKILL");
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${binary}: ${error.message}`, { cause: error }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.stdin === undefined ? undefined : Buffer.from(options.stdin));
  });
}

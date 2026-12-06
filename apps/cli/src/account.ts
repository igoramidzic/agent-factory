/**
 * Signing in and connecting repositories from the terminal. The person approves in
 * their browser; this side only shows a code, waits, and saves the token it is given.
 */

import { spawn } from "node:child_process";
import { ApiError, type AccountClient } from "@af/client";
import type { ConnectionDto, DevicePollResponse } from "@af/core";

export interface AccountIo {
  out(line: string): void;
  /** Resolves early when `signal` fires. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Best effort; the URL is always printed as well. */
  openUrl(url: string): void;
}

export const defaultAccountIo: AccountIo = {
  out: (line) => console.log(line),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    }),
  openUrl(url) {
    const [command, args] =
      process.platform === "darwin"
        ? ["open", [url]]
        : process.platform === "win32"
          ? ["cmd", ["/c", "start", "", url]]
          : ["xdg-open", [url]];
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true });
      // No browser (a server, a container) is not an error: the URL is on screen.
      child.on("error", () => undefined);
      child.unref();
    } catch {
      // Same.
    }
  },
};

export type Granted = Extract<DevicePollResponse, { status: "granted" }>;

/** Runs a device-code sign-in to the end. Null when it was interrupted. */
export async function deviceLogin(
  client: Pick<AccountClient, "startLogin" | "pollLogin">,
  io: AccountIo,
  options: { browser: boolean; signal?: AbortSignal },
): Promise<Granted | null> {
  const login = await client.startLogin();
  io.out(`To sign in, open ${login.verificationUri} and enter this code:`);
  io.out("");
  io.out(`    ${login.userCode}`);
  io.out("");
  if (options.browser) io.openUrl(login.verificationUri);
  io.out("Waiting for you to approve it there…");

  let interval = Math.max(1, login.interval);
  const deadline = Date.now() + login.expiresIn * 1000;
  while (Date.now() < deadline) {
    await io.sleep(interval * 1000, options.signal);
    if (options.signal?.aborted) return null;
    let poll: DevicePollResponse;
    try {
      poll = await client.pollLogin(login.deviceCode);
    } catch (error) {
      // A dropped connection while waiting is worth another try; a refusal is not.
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) continue;
      throw error;
    }
    if (poll.status === "granted") return poll;
    if (poll.interval) interval = poll.interval;
  }
  throw new Error("The sign-in code expired before it was approved. Run `af login` again.");
}

export function repoCount(count: number): string {
  return count === 1 ? "1 repository" : `${count} repositories`;
}

/**
 * Sends the person to choose repositories, then waits until the choice shows up.
 * Returns the connection as it is at the end.
 */
export async function connectRepos(
  client: Pick<AccountClient, "connections" | "syncConnection">,
  io: AccountIo,
  options: {
    browser: boolean;
    wait: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** What to say while waiting; the default suits the `af connect` command. */
    waitingLine?: string;
  },
): Promise<ConnectionDto> {
  const { connections } = await client.connections();
  const current = connections[0];
  if (!current) {
    throw new Error(
      "No source-control account is connected to this login. Run `af login` to sign in with one.",
    );
  }
  let latest = await client.syncConnection(current.provider);
  if (!options.wait) return latest;

  io.out(`Choose which repositories Agent Factory may work on (${repoCount(latest.repos)} now):`);
  io.out("");
  io.out(`    ${current.installUrl}`);
  io.out("");
  if (options.browser) io.openUrl(current.installUrl);
  io.out(
    options.waitingLine ??
      "Waiting for your choice… (Ctrl-C to stop waiting; `af connect --no-wait` re-checks)",
  );

  const before = latest.repos;
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60_000);
  while (Date.now() < deadline) {
    await io.sleep(3000, options.signal);
    if (options.signal?.aborted) break;
    try {
      latest = await client.syncConnection(current.provider);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) continue;
      throw error;
    }
    if (latest.repos !== before) break;
  }
  return latest;
}

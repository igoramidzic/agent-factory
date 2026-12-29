/** What every sandbox provider does the same way, whatever its sandboxes are made of. */

import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { ExecResult, SandboxAbandoned } from "@af/core";
import type { RunResult } from "./process";

export class SandboxError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SandboxError";
  }
}

export const NAME_PREFIX = "af-sbx-";
export const newSandboxName = () =>
  `${NAME_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;

/** Per stream, unless a deployment says otherwise. */
export const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

/** Throws for a name that could be read as something else on a command line. */
export function checkEnvNames(env: Record<string, string>): void {
  for (const name of Object.keys(env))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      throw new SandboxError(`Invalid environment variable name "${name}".`);
}

export const text = (buffer: Buffer) => buffer.toString("utf8");

/** What a failed command said about it. */
export const describe = (result: RunResult) =>
  text(result.stderr).trim() || text(result.stdout).trim() || `exit code ${result.exitCode}`;

export const execResult = ({ exitCode, stdout, stderr, timedOut }: RunResult): ExecResult => ({
  exitCode,
  stdout: text(stdout),
  stderr: text(stderr),
  timedOut,
});

/** When a sandbox was made, and the labels it was given. */
export interface SandboxRecord {
  createdAt: number;
  labels: Record<string, string>;
}

/** Only what is text, of labels that came from outside this process. */
export const textLabels = (labels: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(labels ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

export const writeRecord = (file: string, labels: Record<string, string> = {}) =>
  writeFile(file, JSON.stringify({ createdAt: Date.now(), labels } satisfies SandboxRecord));

/** One that cannot be read has no date, and so counts as old. */
export async function readRecord(file: string): Promise<SandboxRecord> {
  try {
    const { createdAt, labels } = JSON.parse(await readFile(file, "utf8")) as Partial<
      Record<keyof SandboxRecord, unknown>
    >;
    return { createdAt: Number(createdAt), labels: textLabels(labels) };
  } catch {
    return { createdAt: 0, labels: {} };
  }
}

/** Whether nobody uses a sandbox any more: its owner says so, or its age where the owner cannot. */
export async function leftBehind(
  { createdAt, labels }: SandboxRecord,
  olderThanMs: number,
  abandoned?: SandboxAbandoned,
  now = Date.now(),
): Promise<boolean> {
  // Without a usable date it cannot be proven young.
  const age = Number.isFinite(createdAt) && createdAt > 0 ? now - createdAt : Infinity;
  return (await abandoned?.(labels, age)) ?? age >= olderThanMs;
}

import { stripVTControlCharacters } from "node:util";
import { setupFailureSchema, type SetupFailure } from "../api-contract";
import type { PnpmBundle, Sandbox } from "../ports/sandbox";
import { NON_INTERACTIVE_ENV } from "./verify";

const install = "pnpm install --frozen-lockfile --ignore-scripts --offline";

// Recognize a whole, simple install only. Never tokenize or splice shell code.
function privateCommand(command: string) {
  return /^pnpm[ \t]+install(?:[ \t]+--(?:offline|frozen-lockfile|ignore-scripts))*$/.test(
    command.trim(),
  )
    ? install
    : command;
}

async function pnpmFailure(box: Sandbox, output: string): Promise<SetupFailure> {
  const text = stripVTControlCharacters(output);
  const reason = /\bERR_PNPM_NO_OFFLINE_META\b/.test(text)
    ? "metadata"
    : /\bERR_PNPM_NO_OFFLINE_TARBALL\b/.test(text)
      ? "package"
      : "failed";
  if (reason === "failed") return { reason };
  // pnpm wraps long names. Require a complete message and a matching lock
  // entry before returning even a single identifier from untrusted output.
  const name = (
    reason === "metadata"
      ? /Failed to resolve ([\s\S]{1,160}?)\s+in\s+package mirror/.exec(text)
      : /Failed to fetch tarball for ([\s\S]{1,160}?)@\d/.exec(text)
  )?.[1]?.replace(/\r?\n +/g, "");
  if (name && setupFailureSchema.safeParse({ reason, dependency: name }).success) {
    const lock = await box.readFile("pnpm-lock.yaml").catch(() => undefined);
    if (
      lock &&
      new TextDecoder()
        .decode(lock)
        .split("\n")
        .some((line) => line.startsWith("  '" + name + "@") || line.startsWith("  " + name + "@"))
    )
      return { reason, dependency: name };
  }
  return { reason };
}

/** Setup output is never streamed, logged or sent to the reviewer. */
export async function runPrivateSetup(
  box: Sandbox,
  commands: readonly string[],
  limitMs: number,
  beforeStep?: (step: number, timeoutMs: number, total: number) => Promise<void>,
  deadline = Infinity,
  mirror?: PnpmBundle,
): Promise<SetupFailure | undefined> {
  const steps: (string | PnpmBundle)[] = commands.map(privateCommand);
  // Only a recognized install can use a bundle. Import it into the pristine
  // box before executing any repository-provided setup step.
  if (mirror && steps.includes(install)) steps.unshift(mirror);
  for (const [index, command] of steps.entries()) {
    const timeoutMs = Math.min(
      limitMs,
      deadline - Date.now(),
      typeof command === "string" ? Infinity : command.timeoutMs,
    );
    if (timeoutMs <= 0) return { reason: "timeout" };
    await beforeStep?.(index + 1, timeoutMs, steps.length);
    if (typeof command !== "string") {
      const reason = await command.prepare(box, timeoutMs);
      if (reason !== "ready") return { reason };
      continue;
    }
    const result = await box.exec(command, { timeoutMs, env: NON_INTERACTIVE_ENV });
    if (result.timedOut) return { reason: "timeout" };
    if (result.exitCode !== 0) {
      if (command === install)
        return pnpmFailure(box, result.stdout.slice(-4096) + "\n" + result.stderr.slice(-4096));
      return { reason: "failed" };
    }
  }
  return undefined;
}

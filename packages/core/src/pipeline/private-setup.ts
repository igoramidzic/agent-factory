import { stripVTControlCharacters } from "node:util";
import { setupFailureSchema, type SetupFailure } from "../api-contract";
import type {
  PnpmBundle,
  Sandbox,
  PackageDownload,
  PackageRegistry,
  TestService,
} from "../ports/sandbox";
import { NON_INTERACTIVE_ENV, privatePnpmInstall as install, privateDotnetRestore } from "./verify";

/** Only the selected service names can cross the runner boundary. Keep runtime
 * diagnostics and disposable connection strings out of setup receipts. */
export async function prepareServices(box: Sandbox, services: TestService[], signal: AbortSignal) {
  if (!services.length) return { env: {} };
  signal.throwIfAborted();
  try {
    if (!box.startServices) throw new Error("Isolated services unavailable");
    const env = await box.startServices(services, signal);
    signal.throwIfAborted();
    return { env };
  } catch {
    signal.throwIfAborted();
    return { failure: { reason: "service" as const, services } };
  }
}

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
  beforeStep?: (
    step: number,
    timeoutMs: number,
    total: number,
    registry?: PackageDownload["family"],
  ) => Promise<void>,
  deadline = Infinity,
  mirror?: PnpmBundle,
  packages?: { registry: PackageRegistry; downloads: PackageDownload[]; signal: AbortSignal },
): Promise<SetupFailure | undefined> {
  const steps: (string | PnpmBundle | PackageDownload)[] = commands.map(privateCommand);
  const env: Record<string, string> = { ...NON_INTERACTIVE_ENV };
  let unavailable = false;
  let nuget = false;
  // Only a recognized install can use a bundle. Import it into the pristine
  // box before executing any repository-provided setup step.
  if (mirror && steps.includes(install)) steps.unshift(mirror);
  else if (packages) steps.unshift(...packages.downloads);
  for (const [index, command] of steps.entries()) {
    const timeoutMs = Math.min(
      limitMs,
      deadline - Date.now(),
      typeof command === "string" || "family" in command ? Infinity : command.timeoutMs,
    );
    if (timeoutMs <= 0) return { reason: "timeout" };
    if (typeof command !== "string" && "family" in command)
      await beforeStep?.(index + 1, timeoutMs, steps.length, command.family);
    else await beforeStep?.(index + 1, timeoutMs, steps.length);
    if (typeof command !== "string") {
      if ("family" in command && packages) {
        const result = await packages.registry.prepare(box, command, packages.signal, timeoutMs);
        packages.signal.throwIfAborted();
        if (result === "timeout") return { reason: "timeout" };
        // A populated offline image can still succeed during a registry outage.
        if (result === "ready") {
          Object.assign(env, command.env);
          if (command.family === "dotnet") nuget = true;
        } else unavailable = true;
        continue;
      }
      if (!("prepare" in command)) return { reason: "failed" };
      const reason = await command.prepare(box, timeoutMs);
      if (reason !== "ready") return { reason };
      continue;
    }
    const line = nuget && command === privateDotnetRestore() ? privateDotnetRestore(true) : command;
    const result = await box.exec(line, { timeoutMs, env });
    if (result.timedOut) return { reason: "timeout" };
    if (result.exitCode !== 0) {
      if (unavailable) return { reason: "registry" };
      if (command === install)
        return pnpmFailure(box, result.stdout.slice(-4096) + "\n" + result.stderr.slice(-4096));
      return { reason: "failed" };
    }
  }
  return undefined;
}

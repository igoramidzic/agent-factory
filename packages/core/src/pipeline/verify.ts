/**
 * Deterministic verification: the pipeline, not the agent, decides which checks
 * run and reports what they printed. Commands are planned once, from the base
 * commit, so a change cannot weaken its own checks.
 */

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Repo } from "../domain";
import type { Sandbox } from "../ports/sandbox";
import type { CheckReport } from "../review/prompts";
import { shellQuote, tail } from "./shell";
import type { VerifyPlan } from "./state";

export const REPO_CONFIG_FILE = ".agent-factory.yml";

const repoFileSchema = z.object({
  setup: z.array(z.string()).optional(),
  verify: z.array(z.string()).optional(),
});

async function exists(sandbox: Sandbox, file: string): Promise<boolean> {
  return (await sandbox.exec(`test -e ${shellQuote(file)}`)).exitCode === 0;
}

async function readText(sandbox: Sandbox, file: string): Promise<string | null> {
  if (!(await exists(sandbox, file))) return null;
  return new TextDecoder().decode(await sandbox.readFile(file));
}

export async function planVerification(sandbox: Sandbox, repo: Repo): Promise<VerifyPlan> {
  const detected = await detect(sandbox);

  if (repo.verify || repo.setup) {
    return {
      setup: repo.setup ?? detected.setup,
      verify: repo.verify ?? detected.verify,
      source: "catalog",
    };
  }

  const raw = await readText(sandbox, REPO_CONFIG_FILE);
  if (raw !== null) {
    const parsed = repoFileSchema.safeParse(parseYaml(raw));
    if (parsed.success && (parsed.data.setup || parsed.data.verify)) {
      return {
        setup: parsed.data.setup ?? detected.setup,
        verify: parsed.data.verify ?? detected.verify,
        source: "repo-file",
      };
    }
  }
  return detected;
}

async function detect(sandbox: Sandbox): Promise<VerifyPlan> {
  const setup: string[] = [];
  const verify: string[] = [];

  const packageJson = await readText(sandbox, "package.json");
  if (packageJson !== null) {
    let scripts: Record<string, string> = {};
    try {
      const parsed = JSON.parse(packageJson) as { scripts?: Record<string, string> };
      scripts = parsed.scripts ?? {};
    } catch {
      // An unreadable package.json means no scripts to run.
    }
    const manager = (await exists(sandbox, "pnpm-lock.yaml"))
      ? "pnpm"
      : (await exists(sandbox, "yarn.lock"))
        ? "yarn"
        : "npm";
    if (manager === "pnpm") {
      setup.push(
        "(command -v pnpm >/dev/null 2>&1 || corepack enable pnpm >/dev/null 2>&1 || npm install -g pnpm) && pnpm install --frozen-lockfile",
      );
    } else if (manager === "yarn") {
      setup.push(
        "(command -v yarn >/dev/null 2>&1 || corepack enable yarn >/dev/null 2>&1 || npm install -g yarn) && yarn install",
      );
    } else {
      setup.push((await exists(sandbox, "package-lock.json")) ? "npm ci" : "npm install");
    }
    for (const name of ["lint", "typecheck", "test"]) {
      const script = scripts[name];
      if (!script || script.includes("no test specified")) continue;
      verify.push(`${manager} run ${name}`);
    }
  }

  if (await exists(sandbox, "go.mod")) {
    verify.push("go vet ./...", "go test ./...");
  }
  if (await exists(sandbox, "Cargo.toml")) {
    verify.push("cargo test");
  }
  const pyproject = await readText(sandbox, "pyproject.toml");
  if (pyproject?.includes("pytest")) {
    verify.push("python -m pytest -q");
  }

  if (verify.length === 0) {
    const makefile = await readText(sandbox, "Makefile");
    if (makefile !== null) {
      if (/^lint:/m.test(makefile)) verify.push("make lint");
      if (/^test:/m.test(makefile)) verify.push("make test");
    }
  }

  return { setup, verify, source: verify.length > 0 || setup.length > 0 ? "detected" : "none" };
}

const NON_INTERACTIVE_ENV = {
  CI: "true",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  npm_config_fund: "false",
  npm_config_audit: "false",
};

export interface SetupResult {
  command: string;
  exitCode: number;
  outputTail: string;
}

export async function runSetup(
  sandbox: Sandbox,
  commands: readonly string[],
  timeoutMs: number,
): Promise<SetupResult[]> {
  const results: SetupResult[] = [];
  for (const command of commands) {
    const result = await sandbox.exec(command, { timeoutMs, env: NON_INTERACTIVE_ENV });
    results.push({
      command,
      exitCode: result.exitCode,
      outputTail: tail(`${result.stdout}\n${result.stderr}`.trim(), 4000),
    });
    if (result.exitCode !== 0) break;
  }
  return results;
}

/** Run each check. `baseline` marks failures that already existed on the base commit. */
export async function runChecks(
  sandbox: Sandbox,
  commands: readonly string[],
  baseline: readonly CheckReport[] | null,
  timeoutMs: number,
): Promise<(CheckReport & { durationMs: number })[]> {
  const reports: (CheckReport & { durationMs: number })[] = [];
  for (const command of commands) {
    const started = Date.now();
    const result = await sandbox.exec(command, { timeoutMs, env: NON_INTERACTIVE_ENV });
    const passed = result.exitCode === 0 && !result.timedOut;
    const base = baseline?.find((check) => check.command === command);
    reports.push({
      command,
      exitCode: result.exitCode,
      passed,
      failedOnBase: !passed && base !== undefined && !base.passed,
      timedOut: result.timedOut,
      outputTail: tail(`${result.stdout}\n${result.stderr}`.trim(), 8000),
      durationMs: Date.now() - started,
    });
  }
  return reports;
}

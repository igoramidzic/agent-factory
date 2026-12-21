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

export const privatePnpmInstall = "pnpm install --frozen-lockfile --ignore-scripts --offline";
export function privateDotnetRestore(prefetched = false) {
  const restore = prefetched ? "dotnet restore --source /tmp/af-nuget" : "dotnet restore";
  return (
    "if test -d /opt/nuget; then " +
    restore +
    ' --source /opt/nuget --packages "$PWD/.af-nuget"; else ' +
    restore +
    ' --packages "$PWD/.af-nuget"; fi'
  );
}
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

export async function planVerification(
  sandbox: Sandbox,
  repo: Repo,
  mode: "background" | "private" = "background",
): Promise<VerifyPlan> {
  let overrides: z.infer<typeof repoFileSchema> = repo;
  let source: VerifyPlan["source"] = "catalog";
  if (!repo.verify && !repo.setup) {
    const raw = await readText(sandbox, REPO_CONFIG_FILE);
    const parsed = raw === null ? null : repoFileSchema.safeParse(parseYaml(raw));
    if (!parsed?.success || (!parsed.data.setup && !parsed.data.verify)) {
      return detect(sandbox, true, mode);
    }
    overrides = parsed.data;
    source = "repo-file";
  }
  const detected = await detect(sandbox, overrides.verify === undefined, mode);
  return {
    setup: overrides.setup ?? detected.setup,
    verify: overrides.verify ?? detected.verify,
    source,
  };
}

/** Files that pin tool versions, which mise reads. */
const VERSION_FILES = [
  ".tool-versions",
  "mise.toml",
  ".mise.toml",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".go-version",
  ".ruby-version",
  ".java-version",
];

/** A manifest that implies a tool, for tools the default image does not carry. */
const IMPLIED_TOOLS: { files: string[]; command: string; tool: string }[] = [
  { files: ["go.mod"], command: "go", tool: "go@latest" },
  { files: ["Gemfile"], command: "ruby", tool: "ruby@latest" },
  { files: ["pom.xml", "build.gradle", "build.gradle.kts"], command: "java", tool: "java@lts" },
  { files: ["bun.lock", "bun.lockb"], command: "bun", tool: "bun@latest" },
  { files: ["deno.json", "deno.jsonc"], command: "deno", tool: "deno@latest" },
];

async function existsAny(sandbox: Sandbox, files: readonly string[]): Promise<boolean> {
  const tests = files.map((file) => `test -e ${shellQuote(file)}`).join(" || ");
  return (await sandbox.exec(tests)).exitCode === 0;
}

/**
 * Commands that bring the toolchains to the versions the repository pins. Each
 * does nothing where its installer is absent, as in an image the repository chose
 * itself, which is expected to be complete.
 */
async function toolchainSetup(sandbox: Sandbox): Promise<string[]> {
  const setup: string[] = [];
  if (await existsAny(sandbox, ["rust-toolchain.toml", "rust-toolchain"])) {
    setup.push(
      "if command -v rustup >/dev/null 2>&1; then rustup toolchain install || rustup show active-toolchain; fi",
    );
  }
  if (await exists(sandbox, "global.json")) {
    setup.push(
      'if command -v dotnet-install.sh >/dev/null 2>&1; then dotnet --version >/dev/null 2>&1 || dotnet-install.sh --jsonfile global.json --install-dir "$DOTNET_ROOT" --no-path; fi',
    );
  }
  if (await existsAny(sandbox, VERSION_FILES)) {
    setup.push("if command -v mise >/dev/null 2>&1; then mise install; fi");
  }
  for (const { files, command, tool } of IMPLIED_TOOLS) {
    if (!(await existsAny(sandbox, files))) continue;
    setup.push(
      `command -v ${command} >/dev/null 2>&1 || { command -v mise >/dev/null 2>&1 && mise use --global ${tool}; }`,
    );
  }
  return setup;
}

async function detect(
  sandbox: Sandbox,
  autoVerify: boolean,
  mode: "background" | "private",
): Promise<VerifyPlan> {
  const setup: string[] = [];
  const verify: string[] = [];

  const packageJson = await readText(sandbox, "package.json");
  const pnpm = packageJson !== null && (await exists(sandbox, "pnpm-lock.yaml"));
  // Offline images supply the approved toolchains. Never bootstrap tools from
  // the network or provision them only in the setup container's home directory.
  const offline = mode === "private";
  if (!offline) setup.push(...(await toolchainSetup(sandbox)));
  if (packageJson !== null) {
    let scripts: Record<string, string> = {};
    try {
      const parsed = JSON.parse(packageJson) as { scripts?: Record<string, string> };
      scripts = parsed.scripts ?? {};
    } catch {
      // An unreadable package.json means no scripts to run.
    }
    const manager = pnpm ? "pnpm" : (await exists(sandbox, "yarn.lock")) ? "yarn" : "npm";
    if (manager === "pnpm") {
      setup.push(
        mode === "private"
          ? privatePnpmInstall
          : "(command -v pnpm >/dev/null 2>&1 || corepack enable pnpm >/dev/null 2>&1 || npm install -g pnpm) && pnpm install --frozen-lockfile",
      );
    } else if (manager === "yarn") {
      setup.push(
        offline
          ? 'case "$(yarn --version)" in 1.*) yarn install --frozen-lockfile --offline --ignore-scripts --non-interactive ;; *) YARN_ENABLE_NETWORK=0 YARN_ENABLE_SCRIPTS=false yarn install --immutable --mode=skip-builds ;; esac'
          : "(command -v yarn >/dev/null 2>&1 || corepack enable yarn >/dev/null 2>&1 || npm install -g yarn) && yarn install",
      );
    } else {
      const locked = await exists(sandbox, "package-lock.json");
      const command = locked ? "npm ci" : "npm install";
      setup.push(
        offline
          ? command +
              " --offline --ignore-scripts --no-audit --no-fund" +
              (locked ? "" : " --package-lock=false")
          : command,
      );
    }
    const checks = ["lint", "typecheck", "test"];
    if (
      offline &&
      (typeof scripts.test !== "string" ||
        !scripts.test ||
        scripts.test.includes("no test specified"))
    ) {
      if (scripts["test:ci"]) checks.push("test:ci");
      else if (scripts.check) checks.push("check");
    }
    for (const name of checks) {
      const script = scripts[name];
      if (typeof script !== "string" || !script || script.includes("no test specified")) continue;
      verify.push(`${manager} run ${name}`);
    }
  }

  if (await exists(sandbox, "go.mod")) {
    verify.push("go vet ./...", "go test ./...");
  }
  if (await exists(sandbox, "Cargo.toml")) {
    setup.push("cargo fetch");
    verify.push(
      "cargo fmt --all --check",
      "cargo clippy --all-targets -- -D warnings",
      "cargo test",
    );
  }

  const dotnet = await sandbox.exec(
    `ls *.sln *.slnx *.csproj *.fsproj${offline ? " *.vbproj" : ""} 2>/dev/null | head -1; test -e global.json`,
  );
  if (dotnet.stdout.trim() !== "" || dotnet.exitCode === 0) {
    // .NET writes absolute package paths to obj/project.assets.json. Keep
    // restored packages in the same volume as the prepared checkout.
    setup.push(offline ? privateDotnetRestore() : "dotnet restore");
    verify.push("dotnet build --no-restore", "dotnet test --no-build");
  }

  const pyproject = await readText(sandbox, "pyproject.toml");
  const python =
    pyproject !== null ||
    (await existsAny(sandbox, [
      "requirements.txt",
      "requirements-dev.txt",
      "setup.py",
      "uv.lock",
      "poetry.lock",
    ]));
  // Python commands go through `run`, so they use the project's own environment.
  let run = "";
  if (python && offline) {
    // Only the workspace survives a freeze. A fresh venv here also preserves
    // editable package paths and entrypoint shebangs across command copies.
    const setupCommands = ["test ! -e .venv", "test ! -L .venv"];
    if (await exists(sandbox, "uv.lock")) {
      setupCommands.push(
        "UV_PYTHON_DOWNLOADS=never uv sync --offline --frozen --all-extras --dev --link-mode copy",
      );
    } else if (await exists(sandbox, "poetry.lock")) {
      setupCommands.push("POETRY_VIRTUALENVS_IN_PROJECT=true poetry install --no-interaction");
    } else {
      setupCommands.push("python -m venv --system-site-packages .venv");
      const pip =
        ".venv/bin/python -m pip install --no-index --no-build-isolation --disable-pip-version-check -q";
      for (const file of ["requirements.txt", "requirements-dev.txt"]) {
        if (await exists(sandbox, file)) setupCommands.push(pip + " -r " + file);
      }
      if (
        /^\s*\[(project|build-system)\]/m.test(pyproject ?? "") ||
        (await exists(sandbox, "setup.py"))
      ) {
        setupCommands.push(pip + " -e '.[dev,test]'");
      }
    }
    setup.push(setupCommands.join(" && "));
    run = ".venv/bin/";
  } else if (await exists(sandbox, "uv.lock")) {
    setup.push("uv sync --all-extras --dev");
    run = "uv run ";
  } else if (await exists(sandbox, "poetry.lock")) {
    setup.push("(command -v poetry >/dev/null 2>&1 || pip install -q poetry) && poetry install");
    run = "poetry run ";
  } else if (python) {
    // Outside the checkout, so it is never part of the change.
    const venv = '"$HOME/.af-venv"';
    const installs = [`python -m venv ${venv}`, `${venv}/bin/pip install -q --upgrade pip`];
    if (await exists(sandbox, "requirements.txt")) {
      installs.push(`${venv}/bin/pip install -q -r requirements.txt`);
    }
    if (await exists(sandbox, "requirements-dev.txt")) {
      installs.push(`${venv}/bin/pip install -q -r requirements-dev.txt`);
    }
    if (pyproject !== null || (await exists(sandbox, "setup.py"))) {
      installs.push(
        `(${venv}/bin/pip install -q -e '.[dev,test]' || ${venv}/bin/pip install -q -e '.[dev]' || ${venv}/bin/pip install -q -e '.[test]' || ${venv}/bin/pip install -q -e .)`,
      );
    }
    setup.push(installs.join(" && "));
    run = `${venv}/bin/`;
  }
  if (python && autoVerify) {
    const config = `${pyproject ?? ""}\n${(await readText(sandbox, "requirements-dev.txt")) ?? ""}\n${(await readText(sandbox, "requirements.txt")) ?? ""}`;
    if (/\[tool\.ruff|\bruff\b/.test(config) || (await exists(sandbox, "ruff.toml"))) {
      verify.push(offline ? ".venv/bin/python -m ruff check ." : `${run}ruff check .`);
    }
    if (
      /pytest/.test(config) ||
      (await existsAny(sandbox, ["pytest.ini", "tests", "test", "conftest.py"]))
    ) {
      // Keep a pytest already available to the project interpreter, including
      // the one in the offline image's system packages when visible.
      const install = offline
        ? ".venv/bin/python -m pip install --no-index --disable-pip-version-check -q pytest"
        : run === "uv run "
          ? "uv pip install pytest"
          : `${run}python -m pip install -q pytest`;
      setup.push(`${run}python -I -c 'import pytest' >/dev/null 2>&1 || ${install}`);
      verify.push(`${run}python -m pytest -q`);
    }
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

export const NON_INTERACTIVE_ENV = {
  CI: "true",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  npm_config_fund: "false",
  npm_config_audit: "false",
};

export interface SetupResult {
  command: string;
  exitCode: number;
  outputTail: string;
  durationMs: number;
}

export async function runSetup(
  sandbox: Sandbox,
  commands: readonly string[],
  timeoutMs: number,
): Promise<SetupResult[]> {
  const results: SetupResult[] = [];
  for (const command of commands) {
    const started = Date.now();
    const result = await sandbox.exec(command, { timeoutMs, env: NON_INTERACTIVE_ENV });
    results.push({
      command,
      exitCode: result.exitCode,
      outputTail: tail(`${result.stdout}\n${result.stderr}`.trim(), 4000),
      durationMs: Date.now() - started,
    });
    if (result.exitCode !== 0) break;
  }
  return results;
}

/**
 * Run each check. `baseline` marks failures that already existed on the base commit.
 *
 * With `parallel` the checks run at the same time, which takes about as long as
 * the slowest instead of the sum. Checks that share a build directory, depend on
 * each other's output or together need more memory than there is can fail only
 * because they ran together, so a check that fails is run again alone, and that
 * result is the one that counts.
 */
export async function runChecks(
  sandbox: Sandbox,
  commands: readonly string[],
  baseline: readonly CheckReport[] | null,
  timeoutMs: number,
  options: { parallel?: boolean; env?: Record<string, string> } = {},
): Promise<(CheckReport & { durationMs: number })[]> {
  const run = async (command: string): Promise<CheckReport & { durationMs: number }> => {
    const started = Date.now();
    const result = await sandbox.exec(command, {
      timeoutMs,
      env: { ...options.env, ...NON_INTERACTIVE_ENV },
    });
    const passed = result.exitCode === 0 && !result.timedOut;
    const base = baseline?.find((check) => check.command === command);
    return {
      command,
      exitCode: result.exitCode,
      passed,
      failedOnBase: !passed && base !== undefined && !base.passed,
      timedOut: result.timedOut,
      outputTail: tail(`${result.stdout}\n${result.stderr}`.trim(), 8000),
      durationMs: Date.now() - started,
    };
  };

  const reports: (CheckReport & { durationMs: number })[] = [];
  if (!options.parallel || commands.length < 2) {
    for (const command of commands) reports.push(await run(command));
    return reports;
  }
  reports.push(...(await Promise.all(commands.map(run))));
  for (const [index, report] of reports.entries()) {
    if (report.passed) continue;
    const alone = await run(report.command);
    reports[index] = { ...alone, durationMs: report.durationMs + alone.durationMs };
  }
  return reports;
}

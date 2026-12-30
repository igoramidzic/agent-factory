/** The commands that make a fresh checkout usable: its toolchains and its dependencies. */

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Repo } from "../domain";
import type { Sandbox } from "../ports/sandbox";
import { shellQuote } from "./shell";

/** What planning needs of the sandbox that holds the checkout. */
export type Checkout = Pick<Sandbox, "exec" | "readFile">;

const REPO_CONFIG_FILE = ".agent-factory.yml";

const repoFileSchema = z.object({ setup: z.array(z.string()).optional() });

async function exists(checkout: Checkout, file: string): Promise<boolean> {
  return (await checkout.exec(`test -e ${shellQuote(file)}`)).exitCode === 0;
}

async function readText(checkout: Checkout, file: string): Promise<string | null> {
  if (!(await exists(checkout, file))) return null;
  return new TextDecoder().decode(await checkout.readFile(file));
}

/** From the catalog, else the repository's own file, else what its manifests call for. */
export async function planSetup(
  checkout: Checkout,
  repo: Pick<Repo, "setup">,
  /** Its folder, where it shares the box with other repositories. */
  folder = "",
): Promise<string[]> {
  if (repo.setup) return repo.setup;
  const file = await readText(checkout, REPO_CONFIG_FILE);
  return (file !== null && declared(file)) || detect(checkout, folder);
}

function declared(file: string): string[] | undefined {
  try {
    return repoFileSchema.safeParse(parseYaml(file)).data?.setup;
  } catch {
    // Not YAML. The manifests still say what to install.
    return undefined;
  }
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

async function existsAny(checkout: Checkout, files: readonly string[]): Promise<boolean> {
  const tests = files.map((file) => `test -e ${shellQuote(file)}`).join(" || ");
  return (await checkout.exec(tests)).exitCode === 0;
}

/**
 * Commands that bring the toolchains to the versions the repository pins. Each
 * does nothing where its installer is absent, as in an image the repository chose
 * itself, which is expected to be complete.
 */
async function toolchainSetup(checkout: Checkout): Promise<string[]> {
  const setup: string[] = [];
  if (await existsAny(checkout, ["rust-toolchain.toml", "rust-toolchain"])) {
    setup.push(
      "if command -v rustup >/dev/null 2>&1; then rustup toolchain install || rustup show active-toolchain; fi",
    );
  }
  if (await exists(checkout, "global.json")) {
    setup.push(
      'if command -v dotnet-install.sh >/dev/null 2>&1; then dotnet --version >/dev/null 2>&1 || dotnet-install.sh --jsonfile global.json --install-dir "$DOTNET_ROOT" --no-path; fi',
    );
  }
  if (await existsAny(checkout, VERSION_FILES)) {
    setup.push("if command -v mise >/dev/null 2>&1; then mise install; fi");
  }
  for (const { files, command, tool } of IMPLIED_TOOLS) {
    if (!(await existsAny(checkout, files))) continue;
    setup.push(
      `command -v ${command} >/dev/null 2>&1 || { command -v mise >/dev/null 2>&1 && mise use --global ${tool}; }`,
    );
  }
  return setup;
}

async function detect(checkout: Checkout, folder: string): Promise<string[]> {
  const has = (file: string) => exists(checkout, file);
  const setup = await toolchainSetup(checkout);

  if (await has("package.json")) {
    if (await has("pnpm-lock.yaml")) {
      setup.push(
        "(command -v pnpm >/dev/null 2>&1 || corepack enable pnpm >/dev/null 2>&1 || npm install -g pnpm) && pnpm install --frozen-lockfile",
      );
    } else if (await has("yarn.lock")) {
      setup.push(
        "(command -v yarn >/dev/null 2>&1 || corepack enable yarn >/dev/null 2>&1 || npm install -g yarn) && yarn install",
      );
    } else {
      // A lock file that setup made would be saved as a change of the chat.
      setup.push((await has("package-lock.json")) ? "npm ci" : "npm install --no-package-lock");
    }
  }

  if (await has("Cargo.toml")) setup.push("cargo fetch");

  const dotnet = await checkout.exec(
    "ls *.sln *.slnx *.csproj *.fsproj 2>/dev/null | head -1; test -e global.json",
  );
  if (dotnet.stdout.trim() !== "" || dotnet.exitCode === 0) setup.push("dotnet restore");

  setup.push(...(await pythonSetup(checkout, folder)));
  return setup;
}

async function pythonSetup(checkout: Checkout, folder: string): Promise<string[]> {
  const has = (file: string) => exists(checkout, file);
  const pyproject = await readText(checkout, "pyproject.toml");
  const requirements = await readText(checkout, "requirements.txt");
  const development = await readText(checkout, "requirements-dev.txt");
  const setup: string[] = [];
  // Python commands go through `run`, so they use the project's own environment.
  let run: string;
  if (await has("uv.lock")) {
    setup.push("uv sync --all-extras --dev");
    run = "uv run ";
  } else if (await has("poetry.lock")) {
    setup.push("(command -v poetry >/dev/null 2>&1 || pip install -q poetry) && poetry install");
    run = "poetry run ";
  } else {
    const installable = pyproject !== null || (await has("setup.py"));
    if (!installable && requirements === null && development === null) return [];
    // Outside the checkout, so it is never part of the change.
    const venv = `"$HOME/.af-venv${folder && "-" + folder}"`;
    const pip = `${venv}/bin/pip install -q`;
    setup.push(
      [
        `python -m venv ${venv}`,
        `${pip} --upgrade pip`,
        ...(requirements === null ? [] : [`${pip} -r requirements.txt`]),
        ...(development === null ? [] : [`${pip} -r requirements-dev.txt`]),
        ...(installable
          ? [
              `(${pip} -e '.[dev,test]' || ${pip} -e '.[dev]' || ${pip} -e '.[test]' || ${pip} -e .)`,
            ]
          : []),
      ].join(" && "),
    );
    run = `${venv}/bin/`;
  }
  if (
    /pytest/.test([pyproject, requirements, development].join("\n")) ||
    (await existsAny(checkout, ["pytest.ini", "tests", "test", "conftest.py"]))
  ) {
    // Keep a pytest already available to the project interpreter.
    const install =
      run === "uv run " ? "uv pip install pytest" : `${run}python -m pip install -q pytest`;
    setup.push(`${run}python -I -c 'import pytest' >/dev/null 2>&1 || ${install}`);
  }
  return setup;
}

/** Package managers and test runners must neither ask nor watch. */
export const NON_INTERACTIVE_ENV = {
  CI: "true",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  npm_config_fund: "false",
  npm_config_audit: "false",
};
